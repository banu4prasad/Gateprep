"""Sentry error, performance, profiling and structured-log monitoring (opt-in via SENTRY_DSN).

Written for sentry-sdk 3.x. Its defaults collect far more than the 2.x
``send_default_pii=False`` setting did (that option no longer exists): left alone,
events carry the ``access_token`` cookie value, the ``Authorization`` header,
request bodies and stack-frame local variables. Everything below turns those off,
and ``tests/test_sentry.py`` fails if an SDK upgrade changes that.

FastAPI, Starlette and SQLAlchemy are instrumented automatically when installed.
In 3.x the standard-library ``logging`` integration is no longer auto-enabled,
so ``LoggingIntegration`` is listed explicitly to forward ``logging`` records
as Sentry structured logs (and breadcrumbs) without creating duplicate error
issues for handled failures (``event_level=None``). 4xx ``HTTPException``
responses (401, 403, 404, 429, 422 validation errors) are never reported as
errors by the SDK, only 5xx and unhandled exceptions.
"""

from typing import Any

import sentry_sdk
from sentry_sdk.integrations.logging import (
    LoggingIntegration,
    ignore_logger,
    ignore_logger_for_events,
)

from app.core.config import settings

# Request headers whose values may be sent. Anything else (Authorization, Cookie,
# X-Forwarded-For, ...) is reported as [Filtered]. sentry-trace and baggage carry
# the frontend trace id for distributed tracing.
_SAFE_REQUEST_HEADERS = ["accept", "content-type", "user-agent", "sentry-trace", "baggage"]

# Third-party loggers that either emit client IPs/request URLs (uvicorn.access,
# httpx/httpcore) or duplicate already-captured ASGI exceptions (uvicorn.error).
_IGNORED_LOGGERS = ("uvicorn.access", "uvicorn.error", "httpx", "httpcore")


def _configure_ignored_loggers() -> None:
    """Prevent noisy or IP-carrying third-party loggers from reaching Sentry."""
    for name in _IGNORED_LOGGERS:
        ignore_logger(name)
        ignore_logger_for_events(name)


def sentry_options() -> dict[str, Any]:
    """Keyword arguments for ``sentry_sdk.init`` built from settings."""
    options: dict[str, Any] = {
        "dsn": settings.SENTRY_DSN,
        "environment": settings.SENTRY_ENVIRONMENT,
        "release": settings.SENTRY_RELEASE or None,
        "traces_sample_rate": settings.SENTRY_TRACES_SAMPLE_RATE,
        "integrations": [LoggingIntegration()],
        "data_collection": {
            "user_info": False,
            "http_bodies": [],
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "allowlist", "terms": _SAFE_REQUEST_HEADERS}},
            "database_query_data": False,
            "stack_frame_variables": False,
        },
    }
    if settings.SENTRY_PROFILE_SESSION_SAMPLE_RATE > 0:
        options["profile_session_sample_rate"] = settings.SENTRY_PROFILE_SESSION_SAMPLE_RATE
        options["profile_lifecycle"] = "trace"
    return options


def init_sentry() -> bool:
    """Start Sentry if SENTRY_DSN is set. Returns whether it was started."""
    if not settings.SENTRY_DSN:
        return False
    _configure_ignored_loggers()
    sentry_sdk.init(**sentry_options())
    return True
