import logging
import os
from contextlib import asynccontextmanager
from typing import TypedDict
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
from fastapi_cache import FastAPICache
from fastapi_cache.backends.inmemory import InMemoryBackend
from fastapi_cache.backends.redis import RedisBackend
from redis import asyncio as aioredis
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.routes import admin, auth, bookmarks, tests, series
from app.core.config import _is_local_origin, settings
from app.core.csrf import CSRFHeaderMiddleware
from app.core.database import get_db
from app.core.limiter import limiter
from app.core.sentry import init_sentry
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from slowapi import _rate_limit_exceeded_handler

logger = logging.getLogger(__name__)

REDIS_CONNECT_TIMEOUT_SECONDS = 5
REDIS_SOCKET_TIMEOUT_SECONDS = 3


def _redact_redis_url(url: str) -> str:
    """Return scheme://host[:port] with credentials, path, and query stripped."""
    raw = (url or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlsplit(raw)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        return "<redacted>"
    if not scheme or not hostname:
        return "<redacted>"
    host = f"[{hostname}]" if ":" in hostname else hostname
    if port is not None:
        return f"{scheme}://{host}:{port}"
    return f"{scheme}://{host}"


@asynccontextmanager
async def lifespan(app: FastAPI):
    redis = None
    safe_redis_url = _redact_redis_url(settings.REDIS_URL)
    try:
        redis = aioredis.from_url(
            settings.REDIS_URL,
            socket_connect_timeout=REDIS_CONNECT_TIMEOUT_SECONDS,
            socket_timeout=REDIS_SOCKET_TIMEOUT_SECONDS,
        )
        await redis.ping()
        FastAPICache.init(RedisBackend(redis), prefix="gateprep-cache")
    except Exception as exc:
        if redis is not None:
            await redis.close()
            redis = None

        if not _is_local_origin(settings.REDIS_URL):
            raise RuntimeError(
                f"Redis cache unavailable at REDIS_URL={safe_redis_url}"
            ) from exc

        logger.warning(
            "Redis cache unavailable at %s; using in-memory cache. "
            "Set REDIS_URL to a reachable Redis instance for shared production caching.",
            safe_redis_url,
        )
        FastAPICache.init(InMemoryBackend(), prefix="gateprep-cache")
        redis = None

    try:
        yield
    finally:
        if redis is not None:
            await redis.close()


class _DocsUrls(TypedDict, total=False):
    docs_url: str | None
    redoc_url: str | None
    openapi_url: str | None


def _docs_urls(enable_api_docs: bool) -> _DocsUrls:
    """Disable public API docs routes unless ENABLE_API_DOCS is explicitly enabled."""
    if enable_api_docs:
        return {}
    return {"docs_url": None, "redoc_url": None, "openapi_url": None}


# Before the app is created so Sentry can instrument FastAPI/Starlette. No-op without SENTRY_DSN.
init_sentry()

app = FastAPI(
    title="GATE Prep Platform",
    version="2.0.0",
    lifespan=lifespan,
    **_docs_urls(settings.ENABLE_API_DOCS),
)

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)  # type: ignore[arg-type]

# Compress large JSON (question lists, results) before it leaves the Space.
# Added first = innermost: the CSRF/SlowAPI middlewares below stream response
# chunks, so an outer GZip would never see a single small body and would
# ignore minimum_size (compressing even tiny responses).
_LOCAL_DOC_PATHS = {"/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"}
_API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
_PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
_HSTS_VALUE = "max-age=63072000; includeSubDomains"


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Attach baseline security headers to API responses.

    Skips strict CSP on local Swagger/ReDoc docs and downloadable HTML reports
    so neither local API docs nor offline result files break.
    """

    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        headers = response.headers
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        headers.setdefault("Permissions-Policy", _PERMISSIONS_POLICY)
        headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")

        is_local = _is_local_origin(settings.FRONTEND_URL)
        if not is_local:
            headers.setdefault("Strict-Transport-Security", _HSTS_VALUE)

        path = request.url.path
        skip_csp = path.endswith("/result.html") or (
            settings.ENABLE_API_DOCS and path in _LOCAL_DOC_PATHS
        )
        if not skip_csp:
            headers.setdefault("Content-Security-Policy", _API_CSP)
        return response


app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(CSRFHeaderMiddleware)
app.add_middleware(SlowAPIMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "X-Requested-With"],
)
# Outermost: attaches headers to CORS preflights, CSRF 403s, and SlowAPI 429s
# without short-circuiting or altering CORS behavior.
app.add_middleware(SecurityHeadersMiddleware)

app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(tests.router)
app.include_router(bookmarks.router)
app.include_router(series.router)

if settings.ENABLE_LOCAL_UPLOADS and os.path.exists(settings.UPLOAD_DIR):
    app.mount("/uploads", StaticFiles(directory=settings.UPLOAD_DIR), name="uploads")


@app.get("/")
def root():
    return {"status": "ok", "service": "GATE Prep API", "health": "/health"}


@app.get("/health")
def health():
    return {"status": "ok", "version": "2.0.0"}


# Readiness probe for manual diagnostics and benchmarking only; never wire
# automated healthchecks or uptime pingers here (/health stays DB-free).
@app.get("/ready", include_in_schema=False)
@limiter.limit("30/minute")
def ready(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:
        logger.warning("Readiness check failed: %s", type(exc).__name__)
        response.status_code = 503
        return {"status": "unavailable"}
    return {"status": "ready"}


