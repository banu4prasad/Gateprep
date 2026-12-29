import hashlib
import hmac
import ipaddress
import logging
import math
import threading
import time

from slowapi import Limiter
from starlette.requests import Request

from app.core.config import settings

logger = logging.getLogger(__name__)

PROXY_WARNING_THROTTLE_SECONDS = 60.0
_warning_last_logged: dict[str, float] = {}
_warning_lock = threading.Lock()


def _reset_warning_throttle_state() -> None:
    """Clear per-reason warning timestamps (used by tests)."""
    with _warning_lock:
        _warning_last_logged.clear()


def _log_throttled_proxy_warning(reason: str, message: str) -> None:
    """Log a proxy configuration warning at most once per 60s per reason."""
    with _warning_lock:
        now = time.monotonic()
        last_logged = _warning_last_logged.get(reason)
        if (
            last_logged is not None
            and (now - last_logged) < PROXY_WARNING_THROTTLE_SECONDS
        ):
            return
        _warning_last_logged[reason] = now
    logger.warning(message)


def _parse_ip(raw_ip: str | None) -> str | None:
    candidate = (raw_ip or "").strip()
    if not candidate:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def get_real_client_ip(request: Request) -> str:
    """Extract the real client IP from trusted proxy headers or fallback sources.

    When PROXY_SHARED_SECRET matches X-Proxy-Secret, trust the validated
    X-Client-IP header forwarded by the frontend proxy. Otherwise log a warning
    if X-Proxy-Secret was presented and fall back to the last non-empty
    X-Forwarded-For entry (appended by HF's ingress proxy) or socket host.
    """
    proxy_secret = settings.PROXY_SHARED_SECRET
    presented_secret = request.headers.get("x-proxy-secret")
    if presented_secret is not None:
        if proxy_secret and hmac.compare_digest(
            presented_secret.encode("utf-8"),
            proxy_secret.encode("utf-8"),
        ):
            proxied_ip = _parse_ip(request.headers.get("x-client-ip"))
            if proxied_ip:
                return proxied_ip
        elif not proxy_secret:
            _log_throttled_proxy_warning(
                "unset",
                "Ignoring X-Client-IP: X-Proxy-Secret was sent, "
                "but PROXY_SHARED_SECRET is not configured",
            )
        else:
            _log_throttled_proxy_warning(
                "mismatch",
                "Ignoring X-Client-IP: X-Proxy-Secret did not match "
                "configured PROXY_SHARED_SECRET",
            )

    forwarded = request.headers.get("x-forwarded-for") or ""
    parts = [part.strip() for part in forwarded.split(",") if part.strip()]
    if parts:
        # Only inspect the rightmost entry appended by HF's ingress proxy;
        # earlier entries are client-controlled and must not be trusted.
        rightmost_ip = _parse_ip(parts[-1])
        if rightmost_ip:
            return rightmost_ip

    # With `uvicorn --forwarded-allow-ips *`, ProxyHeadersMiddleware sets
    # request.client.host to the LEFTMOST X-Forwarded-For entry when present,
    # so it is lower trust than the rightmost entry handled above.
    client_host = request.client.host if request.client else None
    return _parse_ip(client_host) or "127.0.0.1"


def get_rate_limit_key(request: Request) -> str:
    """Return the SlowAPI rate-limit key, collapsing IPv6 clients to /64."""
    client_ip = get_real_client_ip(request)
    try:
        parsed = ipaddress.ip_address(client_ip)
    except ValueError:
        return client_ip

    if isinstance(parsed, ipaddress.IPv6Address):
        if parsed.ipv4_mapped is not None:
            return str(parsed.ipv4_mapped)
        return str(ipaddress.IPv6Network((parsed, 64), strict=False))
    return str(parsed)


limiter = Limiter(
    key_func=get_rate_limit_key,
    default_limits=["200/minute"],
    enabled=True,
)


LOGIN_ACCOUNT_MAX_FAILURES = 10
LOGIN_ACCOUNT_WINDOW_SECONDS = 15 * 60
LOGIN_ACCOUNT_MAX_BUCKETS = 10_000


class AccountLoginThrottle:
    """Per-account (normalized email) sliding-window throttle for failed logins.

    Keys are HMAC-SHA256 digests so raw/unknown email addresses are not retained
    in memory. Note: in-memory state is per worker process; pair with IP rate
    limiting and shared storage if horizontally scaled.
    """

    def __init__(
        self,
        max_failures: int = LOGIN_ACCOUNT_MAX_FAILURES,
        window_seconds: float = LOGIN_ACCOUNT_WINDOW_SECONDS,
        max_buckets: int = LOGIN_ACCOUNT_MAX_BUCKETS,
    ) -> None:
        self._max_failures = max_failures
        self._window_seconds = window_seconds
        self._max_buckets = max_buckets
        self._failures: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _key(self, email: str) -> str:
        normalized = email.strip().lower().encode("utf-8")
        return hmac.new(
            settings.SECRET_KEY.encode("utf-8"),
            normalized,
            hashlib.sha256,
        ).hexdigest()

    def _prune_locked(self, key: str, now: float) -> list[float]:
        cutoff = now - self._window_seconds
        recent = [ts for ts in self._failures.get(key, ()) if ts > cutoff]
        if recent:
            self._failures[key] = recent
        else:
            self._failures.pop(key, None)
        return recent

    def _evict_if_needed_locked(self, now: float) -> None:
        if len(self._failures) < self._max_buckets:
            return
        cutoff = now - self._window_seconds
        expired = [k for k, v in self._failures.items() if not v or v[-1] <= cutoff]
        for k in expired:
            self._failures.pop(k, None)
        if len(self._failures) >= self._max_buckets:
            oldest_key = min(self._failures, key=lambda k: self._failures[k][0])
            self._failures.pop(oldest_key, None)

    def check_blocked(self, email: str) -> int:
        """Return Retry-After seconds when blocked, else 0."""
        now = time.monotonic()
        key = self._key(email)
        with self._lock:
            recent = self._prune_locked(key, now)
            if len(recent) < self._max_failures:
                return 0
            retry_after = max(1, math.ceil(self._window_seconds - (now - recent[0])))
            return retry_after

    def record_failure(self, email: str) -> None:
        now = time.monotonic()
        key = self._key(email)
        with self._lock:
            recent = self._prune_locked(key, now)
            if not recent:
                self._evict_if_needed_locked(now)
            recent.append(now)
            self._failures[key] = recent

    def reset(self, email: str) -> None:
        key = self._key(email)
        with self._lock:
            self._failures.pop(key, None)

    def clear_all(self) -> None:
        with self._lock:
            self._failures.clear()


login_account_throttle = AccountLoginThrottle()
