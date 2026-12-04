"""Characterization and regression tests for app.main startup, probes, and docs gating.

All tests run with isolated fakes / in-memory SQLite (never a real DB or real Redis)
and never reload app.main.
"""
import asyncio
import logging
import re
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastapi_cache import FastAPICache
from fastapi_cache.backends.inmemory import InMemoryBackend
from fastapi_cache.backends.redis import RedisBackend
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.main as main_module
from app.core.database import Base, get_db
from app.core.limiter import limiter


class _FakeRedisClient:
    """Minimal async Redis test double recording ping and close calls."""

    def __init__(self, *, ping_error: Exception | None = None) -> None:
        self._ping_error = ping_error
        self.ping_calls = 0
        self.close_calls = 0

    async def ping(self) -> bool:
        self.ping_calls += 1
        if self._ping_error is not None:
            raise self._ping_error
        return True

    async def close(self) -> None:
        self.close_calls += 1


def test_lifespan_local_redis_failure_falls_back_to_in_memory_and_closes_client(
    monkeypatch, caplog
):
    fake_client = _FakeRedisClient(ping_error=ConnectionError("local redis down"))
    recorded: list[tuple[tuple, dict]] = []

    def fake_from_url(*args, **kwargs):
        recorded.append((args, kwargs))
        return fake_client

    monkeypatch.setattr(main_module.aioredis, "from_url", fake_from_url)
    monkeypatch.setattr(main_module.settings, "REDIS_URL", "redis://localhost:6379/0")
    FastAPICache.reset()

    async def run() -> None:
        with caplog.at_level(logging.WARNING, logger="app.main"):
            async with main_module.lifespan(main_module.app):
                assert isinstance(FastAPICache.get_backend(), InMemoryBackend)

    try:
        asyncio.run(run())
    finally:
        FastAPICache.reset()

    assert len(recorded) == 1
    assert recorded[0][0] == ("redis://localhost:6379/0",)
    assert fake_client.ping_calls == 1
    assert fake_client.close_calls == 1
    assert any("using in-memory cache" in rec.message for rec in caplog.records)


def test_lifespan_remote_redis_failure_raises_runtime_error_and_closes_client(
    monkeypatch,
):
    fake_client = _FakeRedisClient(ping_error=ConnectionError("remote redis down"))

    monkeypatch.setattr(
        main_module.aioredis,
        "from_url",
        lambda *args, **kwargs: fake_client,
    )
    monkeypatch.setattr(
        main_module.settings,
        "REDIS_URL",
        "rediss://default:SUPER_SECRET_PASSWORD@upstash-host.example.com:6379/0",
    )
    FastAPICache.reset()

    async def run() -> None:
        with pytest.raises(RuntimeError, match="Redis cache unavailable"):
            async with main_module.lifespan(main_module.app):
                pass

    try:
        asyncio.run(run())
    finally:
        FastAPICache.reset()

    assert fake_client.ping_calls == 1
    assert fake_client.close_calls == 1


def test_lifespan_healthy_redis_initializes_backend_and_closes_on_shutdown(monkeypatch):
    fake_client = _FakeRedisClient()

    monkeypatch.setattr(
        main_module.aioredis,
        "from_url",
        lambda *args, **kwargs: fake_client,
    )
    monkeypatch.setattr(
        main_module.settings,
        "REDIS_URL",
        "rediss://default:pass@upstash-host.example.com:6379/0",
    )
    FastAPICache.reset()

    async def run() -> None:
        async with main_module.lifespan(main_module.app):
            backend = FastAPICache.get_backend()
            assert isinstance(backend, RedisBackend)
            assert fake_client.ping_calls == 1
            assert fake_client.close_calls == 0

    try:
        asyncio.run(run())
    finally:
        FastAPICache.reset()

    assert fake_client.close_calls == 1


def test_health_is_static_and_performs_zero_db_queries():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    main_module.app.dependency_overrides[get_db] = lambda: session
    queries: list[str] = []

    def before_cursor_execute(_conn, _cursor, statement, _params, _ctx, _many):
        queries.append(statement)

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        with TestClient(main_module.app, base_url="https://testserver") as client:
            queries.clear()
            response = client.get("/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok", "version": "2.0.0"}
        assert queries == []
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
        main_module.app.dependency_overrides.clear()
        session.close()
        engine.dispose()


def test_lifespan_passes_redis_timeouts_to_from_url(monkeypatch):
    fake_client = _FakeRedisClient()
    captured_kwargs: dict = {}

    def fake_from_url(*args, **kwargs):
        captured_kwargs.update(kwargs)
        return fake_client

    monkeypatch.setattr(main_module.aioredis, "from_url", fake_from_url)
    monkeypatch.setattr(main_module.settings, "REDIS_URL", "redis://localhost:6379/0")
    FastAPICache.reset()

    async def run() -> None:
        async with main_module.lifespan(main_module.app):
            pass

    try:
        asyncio.run(run())
    finally:
        FastAPICache.reset()

    assert captured_kwargs.get("socket_connect_timeout") == 5
    assert captured_kwargs.get("socket_timeout") == 3


def test_redact_redis_url_strips_credentials_and_handles_invalid_inputs():
    redact = main_module._redact_redis_url
    assert (
        redact("rediss://default:SECRET@host.upstash.io:6379/0")
        == "rediss://host.upstash.io:6379"
    )
    assert (
        redact("redis://default:SECRET@host.upstash.io:6379/0?ssl=true#frag")
        == "redis://host.upstash.io:6379"
    )
    assert redact("redis://localhost") == "redis://localhost"
    assert redact("redis://[::1]:6379/0") == "redis://[::1]:6379"
    assert redact("rediss://:SECRET@[::1]:6380/2") == "rediss://[::1]:6380"
    assert redact("") == ""
    assert redact("   ") == ""
    assert redact("garbage") == "<redacted>"
    assert redact("redis://user:SECRET@host:notaport/0") == "<redacted>"
    assert redact("http://[invalid") == "<redacted>"


def test_lifespan_errors_and_warnings_redact_redis_credentials(monkeypatch, caplog):
    fake_client = _FakeRedisClient(ping_error=ConnectionError("connect failed"))
    monkeypatch.setattr(
        main_module.aioredis,
        "from_url",
        lambda *args, **kwargs: fake_client,
    )

    remote_url = "rediss://default:REMOTE_SECRET@host.upstash.io:6379/0"
    expected_remote = "rediss://host.upstash.io:6379"
    assert main_module._redact_redis_url(remote_url) == expected_remote
    monkeypatch.setattr(main_module.settings, "REDIS_URL", remote_url)
    FastAPICache.reset()

    async def run_remote() -> None:
        with pytest.raises(RuntimeError) as exc_info:
            async with main_module.lifespan(main_module.app):
                pass
        message = str(exc_info.value)
        assert "REMOTE_SECRET" not in message
        prefix, sep, url_token = message.partition("REDIS_URL=")
        assert sep == "REDIS_URL="
        assert prefix == "Redis cache unavailable at "
        assert url_token == expected_remote

    try:
        asyncio.run(run_remote())
    finally:
        FastAPICache.reset()

    local_url = "redis://default:LOCAL_SECRET@localhost:6379/0"
    expected_local = "redis://localhost:6379"
    assert main_module._redact_redis_url(local_url) == expected_local
    monkeypatch.setattr(main_module.settings, "REDIS_URL", local_url)
    caplog.clear()

    async def run_local() -> None:
        with caplog.at_level(logging.WARNING, logger="app.main"):
            async with main_module.lifespan(main_module.app):
                pass

    try:
        asyncio.run(run_local())
    finally:
        FastAPICache.reset()

    assert "LOCAL_SECRET" not in caplog.text
    warnings = [r.message for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    logged_url = (
        warnings[0]
        .removeprefix("Redis cache unavailable at ")
        .partition("; using in-memory cache.")[0]
    )
    assert logged_url == expected_local


def test_lifespan_chained_redis_connection_error_never_contains_credentials(monkeypatch):
    chained_url = "rediss://default:CHAINED_SECRET_PASS@upstash-host.example.com:6379/0"
    expected_chained = "rediss://upstash-host.example.com:6379"
    assert main_module._redact_redis_url(chained_url) == expected_chained
    monkeypatch.setattr(main_module.settings, "REDIS_URL", chained_url)
    FastAPICache.reset()

    async def run() -> None:
        with patch(
            "asyncio.open_connection",
            side_effect=OSError(61, "Connection refused"),
        ):
            with pytest.raises(RuntimeError) as exc_info:
                async with main_module.lifespan(main_module.app):
                    pass
        message = str(exc_info.value)
        assert "CHAINED_SECRET_PASS" not in message
        _, sep, url_token = message.partition("REDIS_URL=")
        assert sep == "REDIS_URL="
        assert url_token == expected_chained

        cause_text = str(exc_info.value.__cause__)
        assert "CHAINED_SECRET_PASS" not in cause_text
        match = re.search(
            r"connecting to (?P<host>[^:\s]+):(?P<port>\d+)", cause_text
        )
        assert match is not None
        assert match.group("host") == "upstash-host.example.com"
        assert match.group("port") == "6379"

    try:
        asyncio.run(run())
    finally:
        FastAPICache.reset()


def test_ready_endpoint_reports_healthy_db():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    main_module.app.dependency_overrides[get_db] = lambda: session
    queries: list[str] = []

    def before_cursor_execute(_conn, _cursor, statement, _params, _ctx, _many):
        queries.append(statement)

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        with TestClient(main_module.app, base_url="https://testserver") as client:
            queries.clear()
            response = client.get("/ready")
        assert response.status_code == 200
        assert response.json() == {"status": "ready"}
        assert any("SELECT 1" in query.upper() for query in queries)
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
        main_module.app.dependency_overrides.clear()
        session.close()
        engine.dispose()


def test_ready_returns_503_and_logs_class_name_only_when_db_fails(caplog):
    class _FailingSession:
        def execute(self, *_args, **_kwargs):
            raise RuntimeError(
                "postgresql+psycopg2://postgres:SUPER_SECRET_DB_PASS@db.example.com:6543/postgres"
            )

    main_module.app.dependency_overrides[get_db] = lambda: _FailingSession()
    try:
        with TestClient(main_module.app, base_url="https://testserver") as client:
            caplog.clear()
            with caplog.at_level(logging.WARNING, logger="app.main"):
                response = client.get("/ready")
        assert response.status_code == 503
        assert response.json() == {"status": "unavailable"}
        assert "SUPER_SECRET_DB_PASS" not in response.text
        assert "db.example.com" not in response.text
        assert "RuntimeError" not in response.text
        warnings = [r.message for r in caplog.records if r.levelno == logging.WARNING]
        assert len(warnings) == 1
        assert "RuntimeError" in warnings[0]
        assert "SUPER_SECRET_DB_PASS" not in warnings[0]
        assert "db.example.com" not in warnings[0]
    finally:
        main_module.app.dependency_overrides.clear()


def test_ready_is_rate_limited_to_30_per_minute(monkeypatch):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    main_module.app.dependency_overrides[get_db] = lambda: session
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    try:
        with TestClient(main_module.app, base_url="https://testserver") as client:
            for idx in range(30):
                resp = client.get("/ready")
                assert resp.status_code == 200, f"request {idx + 1} failed unexpectedly"
            throttled = client.get("/ready")
            assert throttled.status_code == 429
    finally:
        limiter.reset()
        main_module.app.dependency_overrides.clear()
        session.close()
        engine.dispose()


def test_ready_excluded_from_openapi_schema_paths():
    route_paths = {getattr(route, "path", None) for route in main_module.app.routes}
    assert "/ready" in route_paths
    app_paths = set(main_module.app.openapi()["paths"].keys())
    assert "/ready" not in app_paths
    assert "/health" in app_paths

    mini = FastAPI()

    @mini.get("/health")
    def mini_health():
        return {"status": "ok"}

    before_paths = set(mini.openapi()["paths"].keys())
    mini.openapi_schema = None

    @mini.get("/ready", include_in_schema=False)
    def mini_ready():
        return {"status": "ready"}

    after_paths = set(mini.openapi()["paths"].keys())
    assert before_paths == after_paths == {"/health"}


def test_docs_urls_disables_endpoints_for_non_local_frontend_and_keeps_local_defaults():
    for local_url in (
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://[::1]:5173",
    ):
        assert main_module._docs_urls(local_url) == {}

    for prod_url in (
        "https://gateprep.vercel.app",
        "http://localhost.attacker.com",
        "",
        "garbage",
    ):
        assert main_module._docs_urls(prod_url) == {
            "docs_url": None,
            "redoc_url": None,
            "openapi_url": None,
        }


def test_minimal_fastapi_app_respects_docs_urls_and_preserves_openapi_method():
    enabled = FastAPI(
        title="Enabled",
        version="1.0.0",
        **main_module._docs_urls("http://localhost:5173"),
    )

    @enabled.get("/ping")
    def ping_enabled():
        return {"ok": True}

    with TestClient(enabled) as enabled_client:
        assert enabled_client.get("/docs").status_code == 200
        assert enabled_client.get("/redoc").status_code == 200
        assert enabled_client.get("/openapi.json").status_code == 200

    disabled = FastAPI(
        title="Disabled",
        version="1.0.0",
        **main_module._docs_urls("https://gateprep.vercel.app"),
    )

    @disabled.get("/ping")
    def ping_disabled():
        return {"ok": True}

    with TestClient(disabled) as disabled_client:
        assert disabled_client.get("/docs").status_code == 404
        assert disabled_client.get("/redoc").status_code == 404
        assert disabled_client.get("/openapi.json").status_code == 404

    schema = disabled.openapi()
    assert schema["info"]["title"] == "Disabled"
    assert "/ping" in schema["paths"]
