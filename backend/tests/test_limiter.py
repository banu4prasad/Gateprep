import logging

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.requests import Request

from app.core import limiter as limiter_module
from app.core.config import settings
from app.core.database import Base, get_db
from app.core.limiter import get_rate_limit_key, get_real_client_ip, limiter
from app.main import app as fastapi_app


def _make_request(
    headers: dict[str, str] | None = None,
    client: tuple[str, int] | None = ("10.0.0.5", 12345),
) -> Request:
    raw_headers = [
        (key.lower().encode("latin-1"), value.encode("latin-1"))
        for key, value in (headers or {}).items()
    ]
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/auth/login",
        "headers": raw_headers,
        "client": client,
    }
    return Request(scope)


@pytest.mark.parametrize(
    "header_value",
    ["", "   ", ",", " , ", " , , "],
)
def test_blank_or_whitespace_forwarded_header_falls_back_to_client_host(header_value):
    req = _make_request(
        headers={"x-forwarded-for": header_value},
        client=("192.0.2.50", 54321),
    )
    assert get_real_client_ip(req) == "192.0.2.50"


def test_forwarded_header_returns_last_non_empty_entry():
    req = _make_request(
        headers={"x-forwarded-for": "198.51.100.1, 203.0.113.9 , "},
        client=("10.0.0.5", 12345),
    )
    assert get_real_client_ip(req) == "203.0.113.9"


def test_falls_back_to_loopback_when_no_headers_and_no_client():
    req = _make_request(headers={}, client=None)
    assert get_real_client_ip(req) == "127.0.0.1"


def test_matching_proxy_secret_uses_validated_client_ip(monkeypatch):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "super-secret-value")
    req = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": " 198.51.100.42 ",
            "x-forwarded-for": "198.51.100.42, 76.76.21.21",
        },
        client=("10.0.0.5", 12345),
    )
    assert get_real_client_ip(req) == "198.51.100.42"


def test_matching_proxy_secret_normalizes_ipv6_client_ip(monkeypatch):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "super-secret-value")
    req = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": "2001:0db8:0000:0000:0000:0000:0000:0001",
            "x-forwarded-for": "76.76.21.21",
        },
    )
    assert get_real_client_ip(req) == "2001:db8::1"


def test_wrong_proxy_secret_ignores_client_ip_header_and_logs_warning(
    monkeypatch, caplog
):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "super-secret-value")
    req = _make_request(
        headers={
            "x-proxy-secret": "wrong-secret",
            "x-client-ip": "198.51.100.42",
            "x-forwarded-for": "198.51.100.42, 76.76.21.21",
        },
        client=("10.0.0.5", 12345),
    )
    with caplog.at_level(logging.WARNING, logger="app.core.limiter"):
        assert get_real_client_ip(req) == "76.76.21.21"

    warnings = [r.message for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert "super-secret-value" not in warnings[0]
    assert "wrong-secret" not in warnings[0]


def test_non_ascii_proxy_secret_header_does_not_raise_type_error(monkeypatch):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "super-secret-value")
    req = _make_request(
        headers={
            "x-proxy-secret": "secr\xe8t-non-ascii",
            "x-client-ip": "198.51.100.42",
            "x-forwarded-for": "76.76.21.21",
        },
    )
    assert get_real_client_ip(req) == "76.76.21.21"


def test_matching_non_ascii_proxy_secret_succeeds(monkeypatch):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "secr\xe8t-non-ascii")
    req = _make_request(
        headers={
            "x-proxy-secret": "secr\xe8t-non-ascii",
            "x-client-ip": "198.51.100.42",
            "x-forwarded-for": "76.76.21.21",
        },
    )
    assert get_real_client_ip(req) == "198.51.100.42"


def test_unset_proxy_secret_never_trusts_client_ip_and_warns_when_header_sent(
    monkeypatch, caplog
):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "")
    req = _make_request(
        headers={
            "x-proxy-secret": "unexpected-secret",
            "x-client-ip": "198.51.100.42",
            "x-forwarded-for": "76.76.21.21",
        },
    )
    with caplog.at_level(logging.WARNING, logger="app.core.limiter"):
        assert get_real_client_ip(req) == "76.76.21.21"

    warnings = [r.message for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert "unexpected-secret" not in warnings[0]


def test_no_warning_when_proxy_secret_matches_or_header_absent(monkeypatch, caplog):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "super-secret-value")
    matched = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": "198.51.100.42",
        },
    )
    direct = _make_request(headers={"x-forwarded-for": "76.76.21.21"})

    with caplog.at_level(logging.WARNING, logger="app.core.limiter"):
        assert get_real_client_ip(matched) == "198.51.100.42"
        assert get_real_client_ip(direct) == "76.76.21.21"

    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


@pytest.mark.parametrize(
    "bad_client_ip",
    ["", "   ", "not-an-ip", "198.51.100.999", "198.51.100.1, 198.51.100.2"],
)
def test_matching_secret_with_invalid_client_ip_falls_back(monkeypatch, bad_client_ip):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "super-secret-value")
    req = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": bad_client_ip,
            "x-forwarded-for": "76.76.21.21",
        },
        client=("10.0.0.5", 12345),
    )
    assert get_real_client_ip(req) == "76.76.21.21"


def test_login_rate_limit_isolates_distinct_trusted_client_ips_sharing_proxy(
    monkeypatch,
):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)

    def override_get_db():
        db = session_factory()
        try:
            yield db
        finally:
            db.close()

    fastapi_app.dependency_overrides[get_db] = override_get_db
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "proxy-secret-123")
    monkeypatch.setattr(limiter, "enabled", True)
    limiter_module.limiter.reset()

    try:
        with TestClient(fastapi_app, base_url="https://testserver") as client:
            for idx in range(5):
                resp = client.post(
                    "/auth/login",
                    json={"email": "nobody@example.com", "password": "wrongpassword"},
                    headers={
                        "x-proxy-secret": "proxy-secret-123",
                        "x-client-ip": "203.0.113.10",
                        "x-forwarded-for": "203.0.113.10, 76.76.21.21",
                    },
                )
                assert resp.status_code == 401, f"attempt {idx + 1} failed unexpectedly"

            throttled = client.post(
                "/auth/login",
                json={"email": "nobody@example.com", "password": "wrongpassword"},
                headers={
                    "x-proxy-secret": "proxy-secret-123",
                    "x-client-ip": "203.0.113.10",
                    "x-forwarded-for": "203.0.113.10, 76.76.21.21",
                },
            )
            assert throttled.status_code == 429

            other_student = client.post(
                "/auth/login",
                json={"email": "nobody@example.com", "password": "wrongpassword"},
                headers={
                    "x-proxy-secret": "proxy-secret-123",
                    "x-client-ip": "203.0.113.11",
                    "x-forwarded-for": "203.0.113.11, 76.76.21.21",
                },
            )
            assert other_student.status_code == 401
    finally:
        limiter_module.limiter.reset()
        fastapi_app.dependency_overrides.clear()
        engine.dispose()


def test_rate_limit_key_collapses_ipv6_to_64_while_real_ip_keeps_full_address(
    monkeypatch,
):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "super-secret-value")
    req_a = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": "2001:db8:abcd:1234::1",
        }
    )
    req_b = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": "2001:db8:abcd:1234:cafe:babe::99",
        }
    )
    req_other_subnet = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": "2001:db8:abcd:1235::1",
        }
    )
    req_v4_mapped = _make_request(
        headers={
            "x-proxy-secret": "super-secret-value",
            "x-client-ip": "::ffff:198.51.100.42",
        }
    )
    req_forwarded_v6 = _make_request(
        headers={"x-forwarded-for": "2001:db8:9999:0001::dead"}
    )

    assert get_real_client_ip(req_a) == "2001:db8:abcd:1234::1"
    assert get_real_client_ip(req_b) == "2001:db8:abcd:1234:cafe:babe:0:99"
    assert get_rate_limit_key(req_a) == "2001:db8:abcd:1234::/64"
    assert get_rate_limit_key(req_b) == "2001:db8:abcd:1234::/64"
    assert get_rate_limit_key(req_other_subnet) == "2001:db8:abcd:1235::/64"
    assert get_rate_limit_key(req_v4_mapped) == "198.51.100.42"
    assert get_rate_limit_key(req_forwarded_v6) == "2001:db8:9999:1::/64"


def test_login_rate_limit_blocks_ipv6_rotation_within_same_64(monkeypatch):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)

    def override_get_db():
        db = session_factory()
        try:
            yield db
        finally:
            db.close()

    fastapi_app.dependency_overrides[get_db] = override_get_db
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "proxy-secret-123")
    monkeypatch.setattr(limiter, "enabled", True)
    limiter_module.limiter.reset()

    try:
        with TestClient(fastapi_app, base_url="https://testserver") as client:
            for idx in range(5):
                resp = client.post(
                    "/auth/login",
                    json={"email": "nobody@example.com", "password": "wrongpassword"},
                    headers={
                        "x-proxy-secret": "proxy-secret-123",
                        "x-client-ip": f"2001:db8:1111:2222::{idx + 1}",
                    },
                )
                assert resp.status_code == 401

            rotated = client.post(
                "/auth/login",
                json={"email": "nobody@example.com", "password": "wrongpassword"},
                headers={
                    "x-proxy-secret": "proxy-secret-123",
                    "x-client-ip": "2001:db8:1111:2222:dead:beef::99",
                },
            )
            assert rotated.status_code == 429

            other_subnet = client.post(
                "/auth/login",
                json={"email": "nobody@example.com", "password": "wrongpassword"},
                headers={
                    "x-proxy-secret": "proxy-secret-123",
                    "x-client-ip": "2001:db8:1111:2223::1",
                },
            )
            assert other_subnet.status_code == 401
    finally:
        limiter_module.limiter.reset()
        fastapi_app.dependency_overrides.clear()
        engine.dispose()
