import asyncio
import logging

import pytest
from pydantic import ValidationError
from sqlalchemy.exc import ArgumentError

import app.main as main_module
from app.core.config import (
    PASSWORD_URL_ENCODING_MESSAGE,
    Settings,
    _is_local_origin,
    normalize_database_url,
)


def test_normalize_database_url_raises_helpful_error_for_malformed_url(monkeypatch):
    malformed_url = "postgresql://user:pass@localhost:5432/db"

    def fake_make_url(_raw_url):
        raise ArgumentError("malformed URL")

    monkeypatch.setattr("app.core.config.make_url", fake_make_url)

    with pytest.raises(ValueError, match="DATABASE_URL appears malformed") as exc_info:
        normalize_database_url(malformed_url)

    assert str(exc_info.value) == PASSWORD_URL_ENCODING_MESSAGE


@pytest.mark.parametrize(
    "origin",
    [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://[::1]:5173",
    ],
)
def test_is_local_origin_matches_exact_loopback_hosts(origin):
    assert _is_local_origin(origin)


@pytest.mark.parametrize(
    "origin",
    [
        "http://localhost.attacker.com",
        "http://127.0.0.1.attacker.com",
    ],
)
def test_is_local_origin_rejects_hosts_containing_loopback_names(origin):
    assert not _is_local_origin(origin)


def test_remote_redis_host_containing_localhost_does_not_use_memory_fallback(
    monkeypatch,
):
    class UnavailableRedis:
        async def ping(self):
            raise ConnectionError("unavailable")

        async def close(self):
            pass

    monkeypatch.setattr(
        main_module.aioredis,
        "from_url",
        lambda *args, **kwargs: UnavailableRedis(),
    )
    monkeypatch.setattr(
        main_module.settings,
        "REDIS_URL",
        "redis://localhost.attacker.com:6379/0",
    )

    async def start_app():
        with pytest.raises(RuntimeError, match="Redis cache unavailable"):
            async with main_module.lifespan(main_module.app):
                pass

    asyncio.run(start_app())


@pytest.mark.parametrize(
    "proxy_secret",
    ["", "p" * 32],
)
def test_empty_or_long_proxy_shared_secret_logs_no_warning(caplog, proxy_secret):
    with caplog.at_level(logging.WARNING, logger="app.core.config"):
        cfg = Settings(
            _env_file=None,
            DATABASE_URL="sqlite:///./test.sqlite3",
            SECRET_KEY="s" * 32,
            CORS_ORIGINS="http://127.0.0.1:5173",
            PROXY_SHARED_SECRET=proxy_secret,
        )
    assert cfg.PROXY_SHARED_SECRET == proxy_secret
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


def test_short_proxy_shared_secret_logs_startup_warning(caplog):
    short_secret = "short-proxy-secret"
    with caplog.at_level(logging.WARNING, logger="app.core.config"):
        cfg = Settings(
            _env_file=None,
            DATABASE_URL="sqlite:///./test.sqlite3",
            SECRET_KEY="s" * 32,
            CORS_ORIGINS="http://127.0.0.1:5173",
            PROXY_SHARED_SECRET=short_secret,
        )
    assert cfg.PROXY_SHARED_SECRET == short_secret
    warnings = [r.message for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert "32" in warnings[0]
    assert "rotated" in warnings[0]
    assert short_secret not in warnings[0]


def _base_settings_kwargs() -> dict:
    return {
        "DATABASE_URL": "sqlite:///:memory:",
        "SECRET_KEY": "x" * 32,
        "AUTH_COOKIE_SECURE": True,
        "AUTH_COOKIE_SAMESITE": "none",
    }


@pytest.mark.parametrize(
    "override",
    [
        {"ALGORITHM": "none"},
        {"ALGORITHM": "RS256"},
        {"AUTH_COOKIE_SAMESITE": "invalid"},
        {"AUTH_COOKIE_SAMESITE": "none", "AUTH_COOKIE_SECURE": False},
        {"SENTRY_ENVIRONMENT": "   "},
        {"ACCESS_TOKEN_EXPIRE_MINUTES": 0},
        {"ACCESS_TOKEN_EXPIRE_MINUTES": 1441},
        {"PASSWORD_RESET_EXPIRE_MINUTES": 4},
        {"PASSWORD_RESET_EXPIRE_MINUTES": 61},
        {"DB_POOL_SIZE": 0},
        {"DB_MAX_OVERFLOW": -1},
        {"SENTRY_TRACES_SAMPLE_RATE": 1.5},
    ],
)
def test_settings_rejects_invalid_security_values(override):
    kwargs = _base_settings_kwargs()
    kwargs.update(override)
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **kwargs)
