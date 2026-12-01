import hmac
import ipaddress
import logging

from slowapi import Limiter
from starlette.requests import Request

from app.core.config import settings

logger = logging.getLogger(__name__)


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
            logger.warning(
                "Ignoring X-Client-IP: X-Proxy-Secret was sent, "
                "but PROXY_SHARED_SECRET is not configured"
            )
        else:
            logger.warning(
                "Ignoring X-Client-IP: X-Proxy-Secret did not match "
                "configured PROXY_SHARED_SECRET"
            )

    forwarded = request.headers.get("x-forwarded-for") or ""
    parts = [part.strip() for part in forwarded.split(",") if part.strip()]
    if parts:
        return parts[-1]
    return request.client.host if request.client and request.client.host else "127.0.0.1"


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
