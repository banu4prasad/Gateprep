from fastapi.testclient import TestClient

from app.core import csrf as csrf_module
from app.core.config import settings
from app.main import app


def test_health_includes_security_headers(monkeypatch):
    monkeypatch.setattr(settings, "FRONTEND_URL", "https://gateprep.example.com")
    client = TestClient(app)

    response = client.get("/health")

    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    assert "camera=()" in response.headers["permissions-policy"]
    assert response.headers["cross-origin-opener-policy"] == "same-origin"
    assert (
        response.headers["strict-transport-security"]
        == "max-age=63072000; includeSubDomains"
    )
    assert "default-src 'none'" in response.headers["content-security-policy"]
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]


def test_local_docs_skips_strict_csp_and_hsts(monkeypatch):
    monkeypatch.setattr(settings, "FRONTEND_URL", "http://localhost:5173")
    monkeypatch.setattr(settings, "ENABLE_API_DOCS", True)
    client = TestClient(app)

    response = client.get("/docs")

    assert "strict-transport-security" not in response.headers
    assert "content-security-policy" not in response.headers
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"


def test_cors_preflight_keeps_working_with_security_headers():
    allowed_origin = settings.cors_origins_list[0]
    client = TestClient(app)

    response = client.options(
        "/health",
        headers={
            "Origin": allowed_origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Content-Type, X-Requested-With",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == allowed_origin
    assert response.headers["x-content-type-options"] == "nosniff"


def test_csrf_rejection_includes_security_headers(monkeypatch):
    monkeypatch.setattr(csrf_module, "csrf_enabled", True)
    client = TestClient(app)

    response = client.post("/auth/logout")

    assert response.status_code == 403
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert "default-src 'none'" in response.headers["content-security-policy"]


def test_result_html_path_skips_api_csp(monkeypatch):
    monkeypatch.setattr(settings, "FRONTEND_URL", "https://gateprep.example.com")
    client = TestClient(app)

    response = client.get("/tests/attempt/99999/result.html")

    assert "content-security-policy" not in response.headers
    assert response.headers["x-content-type-options"] == "nosniff"


def test_docs_csp_skip_follows_enable_api_docs_not_frontend_url(monkeypatch):
    client = TestClient(app)

    monkeypatch.setattr(settings, "FRONTEND_URL", "http://localhost:5173")
    monkeypatch.setattr(settings, "ENABLE_API_DOCS", False)
    disabled_resp = client.get("/docs")
    assert "content-security-policy" in disabled_resp.headers

    monkeypatch.setattr(settings, "FRONTEND_URL", "https://gateprep.example.com")
    monkeypatch.setattr(settings, "ENABLE_API_DOCS", True)
    enabled_resp = client.get("/docs")
    assert "content-security-policy" not in enabled_resp.headers


def test_uploads_mount_disabled_by_default():
    assert settings.ENABLE_LOCAL_UPLOADS is False
    assert all(getattr(route, "path", None) != "/uploads" for route in app.routes)
