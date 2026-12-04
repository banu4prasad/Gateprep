"""Sentry error and performance monitoring (opt-in via SENTRY_DSN).

Written for sentry-sdk 3.x. Its defaults collect far more than the 2.x
``send_default_pii=False`` setting did (that option no longer exists): left alone,
events carry the ``access_token`` cookie value, the ``Authorization`` header,
request bodies and stack-frame local variables. Everything below turns those off,
and ``tests/test_sentry.py`` fails if an SDK upgrade changes that.

FastAPI, Starlette and SQLAlchemy are instrumented automatically when installed,
so no ``integrations`` list is needed. 4xx ``HTTPException`` responses (401, 403,
404, 429, 422 validation errors) are never reported by the SDK, only 5xx and
unhandled exceptions, so there is no ``before_send`` filter.
"""

from typing import Any

import sentry_sdk

from app.core.config import settings

# Request headers whose values may be sent. Anything else (Authorization, Cookie,
# X-Forwarded-For, ...) is reported as [Filtered]. sentry-trace and baggage carry
# the frontend trace id for distributed tracing.
_SAFE_REQUEST_HEADERS = ["accept", "content-type", "user-agent", "sentry-trace", "baggage"]


def sentry_options() -> dict[str, Any]:
    """Keyword arguments for ``sentry_sdk.init`` built from settings."""
    return {
        "dsn": settings.SENTRY_DSN,
        "environment": settings.SENTRY_ENVIRONMENT,
        "release": settings.SENTRY_RELEASE or None,
        "traces_sample_rate": settings.SENTRY_TRACES_SAMPLE_RATE,
        "data_collection": {
            "user_info": False,
            "http_bodies": [],
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "allowlist", "terms": _SAFE_REQUEST_HEADERS}},
            "database_query_data": False,
            "stack_frame_variables": False,
        },
    }


def init_sentry() -> bool:
    """Start Sentry if SENTRY_DSN is set. Returns whether it was started."""
    if not settings.SENTRY_DSN:
        return False
    sentry_sdk.init(**sentry_options())
    return True
