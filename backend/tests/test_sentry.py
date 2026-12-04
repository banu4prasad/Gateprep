"""Sentry setup: opt-in behaviour and the privacy guarantees we rely on.

sentry-sdk 3.x collects cookies, auth headers, request bodies and stack-frame
locals by default, so these tests send real events through a capturing transport
and fail if any of that reaches Sentry.
"""

import json
from typing import Any

import pytest
import sentry_sdk
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from sentry_sdk.transport import Transport

from app.core import sentry as sentry_module
from app.core.config import settings

FAKE_DSN = "https://publickey@o0.ingest.sentry.io/1"


class CapturingTransport(Transport):
    events: list[dict[str, Any]] = []

    def capture_envelope(self, envelope) -> None:
        for item in envelope.items:
            if item.type == "event":
                self.events.append(item.payload.json)


@pytest.fixture
def captured_events(monkeypatch):
    monkeypatch.setattr(settings, "SENTRY_DSN", FAKE_DSN)
    CapturingTransport.events = []
    sentry_sdk.init(**sentry_module.sentry_options(), transport=CapturingTransport)
    yield CapturingTransport.events
    sentry_sdk.flush()
    sentry_sdk.init()  # back to a disabled client so other tests stay silent


def _app() -> FastAPI:
    app = FastAPI()

    @app.post("/boom")
    async def boom(request: Request):
        await request.body()
        runtime_secret = "local-" + "variable-value"  # built at runtime: only visible as a frame local
        raise RuntimeError(f"failed {len(runtime_secret)}")

    @app.post("/unauthorized")
    async def unauthorized():
        raise HTTPException(status_code=401, detail="nope")

    @app.post("/rate-limited")
    async def rate_limited():
        raise HTTPException(status_code=429, detail="slow down")

    @app.post("/validated")
    async def validated(count: int):
        return count

    return app


def _post(client: TestClient, path: str):
    client.cookies.set("access_token", "COOKIE-TOKEN-VALUE")
    return client.post(
        path,
        json={"password": "hunter2", "new_password": "NEW-PASSWORD", "answer": "EXAM-ANSWER"},
        headers={"Authorization": "Bearer BEARER-VALUE", "X-Forwarded-For": "203.0.113.9"},
    )


# ── opt-in behaviour ─────────────────────────────────────────────────────────


def test_init_sentry_is_a_noop_without_dsn(monkeypatch):
    monkeypatch.setattr(settings, "SENTRY_DSN", "")
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kwargs: calls.append(kwargs))

    assert sentry_module.init_sentry() is False
    assert calls == []


def test_init_sentry_starts_the_sdk_with_settings(monkeypatch):
    monkeypatch.setattr(settings, "SENTRY_DSN", FAKE_DSN)
    monkeypatch.setattr(settings, "SENTRY_ENVIRONMENT", "staging")
    monkeypatch.setattr(settings, "SENTRY_RELEASE", "abc123")
    monkeypatch.setattr(settings, "SENTRY_TRACES_SAMPLE_RATE", 0.25)
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kwargs: calls.append(kwargs))

    assert sentry_module.init_sentry() is True
    assert len(calls) == 1
    assert calls[0]["dsn"] == FAKE_DSN
    assert calls[0]["environment"] == "staging"
    assert calls[0]["release"] == "abc123"
    assert calls[0]["traces_sample_rate"] == 0.25


def test_empty_release_is_passed_as_none(monkeypatch):
    monkeypatch.setattr(settings, "SENTRY_RELEASE", "")

    assert sentry_module.sentry_options()["release"] is None


def test_options_use_no_removed_2x_arguments():
    """send_default_pii was removed in sentry-sdk 3 and raises TypeError in init()."""
    assert "send_default_pii" not in sentry_module.sentry_options()


# ── what reaches Sentry ──────────────────────────────────────────────────────


def test_unhandled_error_is_reported_without_secrets(captured_events):
    client = TestClient(_app(), raise_server_exceptions=False)

    response = _post(client, "/boom")
    sentry_sdk.flush()

    assert response.status_code == 500
    assert len(captured_events) == 1
    event = captured_events[0]
    assert event["exception"]["values"][-1]["type"] == "RuntimeError"

    blob = json.dumps(event)
    for secret in (
        "hunter2",
        "NEW-PASSWORD",
        "EXAM-ANSWER",  # request body
        "COOKIE-TOKEN-VALUE",  # auth cookie
        "BEARER-VALUE",  # Authorization header
        "203.0.113.9",  # client IP via X-Forwarded-For
        "local-variable-value",  # stack-frame local variable
    ):
        assert secret not in blob, f"{secret!r} leaked into the Sentry event"
    assert "user" not in event or not event["user"].get("ip_address")


@pytest.mark.parametrize("path", ["/unauthorized", "/rate-limited", "/validated?count=abc"])
def test_expected_4xx_responses_are_not_reported(captured_events, path):
    client = TestClient(_app(), raise_server_exceptions=False)

    response = _post(client, path)
    sentry_sdk.flush()

    assert 400 <= response.status_code < 500
    assert captured_events == []
