"""Regression tests for Phase 2 Batch 2A (Items 8, 9, 10, 11, 15)."""

from base64 import b64decode
from datetime import datetime, timedelta, timezone
import io
import json
import secrets
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient
from pydantic import ValidationError
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.routes.admin import questions as admin_questions
from app.core.config import Settings, settings
from app.core.database import Base, get_db
from app.core.limiter import limiter, login_account_throttle
from app.core.security import (
    ABSOLUTE_SESSION_LIFETIME,
    SESSION_ROTATION_GRACE_PERIOD,
    create_access_token,
    decode_token,
    generate_reset_token,
    hash_password,
    hash_reset_token,
)
from app.main import app as fastapi_app
from app.models.models import (
    AdminAuditLog,
    PasswordResetToken,
    Question,
    QuestionType,
    Test,
    User,
    UserRole,
)

_STRONG_PW = "StrongP@ss99!"
_ADMIN_PW = "AdminR3auth#99"
_VALID_PNG = b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/"
    "w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg=="
)


@pytest.fixture
def db_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(bind=engine)
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


@pytest.fixture
def client(db_session):
    def override_get_db():
        yield db_session

    fastapi_app.dependency_overrides[get_db] = override_get_db
    with TestClient(fastapi_app, base_url="https://testserver") as test_client:
        yield test_client
    fastapi_app.dependency_overrides.clear()


def _make_user(
    db_session,
    *,
    email: str,
    password: str = _STRONG_PW,
    role: UserRole = UserRole.user,
    is_active: bool = True,
    full_name: str = "Test User",
) -> User:
    user = User(
        email=email,
        full_name=full_name,
        hashed_password=hash_password(password),
        role=role,
        is_active=is_active,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


def _auth_cookie(user: User, db_session, *, started_at: datetime | None = None) -> dict[str, str]:
    session_id = secrets.token_hex(32)
    user.current_session_id = session_id
    user.session_started_at = started_at if started_at is not None else datetime.now(timezone.utc)
    user.previous_session_id = None
    user.previous_session_expires_at = None
    db_session.commit()
    token = create_access_token(
        {
            "sub": str(user.id),
            "role": user.role.value,
            "sid": session_id,
            "auth": "cookie",
        }
    )
    return {settings.AUTH_COOKIE_NAME: token}


# ── Item 8: Absolute session lifetime & refresh rotation ────────────────────


def test_session_past_14_day_absolute_lifetime_rejected_by_deps_and_refresh(client, db_session):
    user = _make_user(db_session, email="expired-session@test.com")
    expired_start = datetime.now(timezone.utc) - ABSOLUTE_SESSION_LIFETIME - timedelta(seconds=5)
    cookies = _auth_cookie(user, db_session, started_at=expired_start)

    assert client.get("/auth/me", cookies=cookies).status_code == 401
    assert client.post("/auth/refresh", cookies=cookies).status_code == 401


def test_missing_session_started_at_fails_closed(client, db_session):
    user = _make_user(db_session, email="null-start@test.com")
    sid = secrets.token_hex(32)
    user.current_session_id = sid
    user.session_started_at = None
    db_session.commit()
    token = create_access_token(
        {"sub": str(user.id), "role": user.role.value, "sid": sid, "auth": "cookie"}
    )
    cookies = {settings.AUTH_COOKIE_NAME: token}

    assert client.get("/auth/me", cookies=cookies).status_code == 401
    assert client.post("/auth/refresh", cookies=cookies).status_code == 401


def test_refresh_grace_window_reissues_current_session_without_rotating_again(client, db_session):
    user = _make_user(db_session, email="grace@test.com")
    login_resp = client.post(
        "/auth/login",
        json={"email": "grace@test.com", "password": _STRONG_PW},
    )
    assert login_resp.status_code == 200
    old_cookie = login_resp.cookies.get(settings.AUTH_COOKIE_NAME)
    assert old_cookie is not None
    old_sid = decode_token(old_cookie)["sid"]

    first_refresh = client.post("/auth/refresh", cookies={settings.AUTH_COOKIE_NAME: old_cookie})
    assert first_refresh.status_code == 200
    rotated_cookie = first_refresh.cookies.get(settings.AUTH_COOKIE_NAME)
    assert rotated_cookie is not None
    rotated_sid = decode_token(rotated_cookie)["sid"]
    assert rotated_sid != old_sid

    # Concurrent tab presenting old_cookie within the 60s grace window gets the
    # already-rotated session id back without rotating a second time.
    second_refresh = client.post("/auth/refresh", cookies={settings.AUTH_COOKIE_NAME: old_cookie})
    assert second_refresh.status_code == 200
    concurrent_cookie = second_refresh.cookies.get(settings.AUTH_COOKIE_NAME)
    assert concurrent_cookie is not None
    assert decode_token(concurrent_cookie)["sid"] == rotated_sid

    db_session.refresh(user)
    assert user.current_session_id == rotated_sid
    assert user.previous_session_id == old_sid

    # Once the grace window expires, old_cookie is rejected everywhere.
    user.previous_session_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db_session.commit()
    assert client.get("/auth/me", cookies={settings.AUTH_COOKIE_NAME: old_cookie}).status_code == 401
    assert client.post("/auth/refresh", cookies={settings.AUTH_COOKIE_NAME: old_cookie}).status_code == 401
    assert client.get("/auth/me", cookies={settings.AUTH_COOKIE_NAME: rotated_cookie}).status_code == 200
    assert SESSION_ROTATION_GRACE_PERIOD == timedelta(seconds=60)


def test_password_reset_clears_all_session_fields(client, db_session):
    admin = _make_user(db_session, email="admin-clear@test.com", password=_ADMIN_PW, role=UserRole.admin)
    student = _make_user(db_session, email="student-clear@test.com", role=UserRole.aspirant)
    login = client.post("/auth/login", json={"email": student.email, "password": _STRONG_PW})
    assert login.status_code == 200
    old_cookie = login.cookies.get(settings.AUTH_COOKIE_NAME)
    assert old_cookie is not None
    client.post("/auth/refresh", cookies={settings.AUTH_COOKIE_NAME: old_cookie})

    token = generate_reset_token()
    db_session.add(
        PasswordResetToken(
            user_id=student.id,
            created_by=admin.id,
            token_hash=hash_reset_token(token),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=15),
        )
    )
    db_session.commit()

    resp = client.post(
        "/auth/reset-password",
        json={"token": token, "password": "BrandNew#Pass42"},
    )
    assert resp.status_code == 200
    db_session.refresh(student)
    assert student.current_session_id is None
    assert student.session_started_at is None
    assert student.previous_session_id is None
    assert student.previous_session_expires_at is None
    assert student.current_ip is None


# ── Item 9: Reset re-auth, fragment URL, rate limit, atomic audit logs ──────


def test_password_reset_requires_admin_reauth_and_logs_without_secrets(client, db_session):
    admin = _make_user(db_session, email="admin-reset@test.com", password=_ADMIN_PW, role=UserRole.admin)
    student = _make_user(db_session, email="student-reset@test.com", role=UserRole.aspirant)
    admin_cookies = _auth_cookie(admin, db_session)

    missing_pw = client.post(f"/admin/users/{student.id}/password-reset", json={}, cookies=admin_cookies)
    assert missing_pw.status_code == 422

    wrong_pw = client.post(
        f"/admin/users/{student.id}/password-reset",
        json={"admin_password": "wrong-admin-password"},
        cookies=admin_cookies,
    )
    assert wrong_pw.status_code == 403
    assert db_session.query(AdminAuditLog).count() == 0

    ok = client.post(
        f"/admin/users/{student.id}/password-reset",
        json={"admin_password": _ADMIN_PW},
        cookies=admin_cookies,
    )
    assert ok.status_code == 200
    payload = ok.json()
    parsed = urlparse(payload["reset_url"])
    assert parsed.query == ""
    raw_token = parse_qs(parsed.fragment)["token"][0]
    assert raw_token

    token_row = db_session.query(PasswordResetToken).filter_by(user_id=student.id).one()
    created = token_row.created_at.replace(tzinfo=timezone.utc) if token_row.created_at.tzinfo is None else token_row.created_at
    expires = token_row.expires_at.replace(tzinfo=timezone.utc) if token_row.expires_at.tzinfo is None else token_row.expires_at
    assert timedelta(minutes=29) <= (expires - created) <= timedelta(minutes=31)

    log = db_session.query(AdminAuditLog).one()
    assert log.actor_user_id == admin.id
    assert log.action == "user.password_reset_created"
    assert log.target_type == "user"
    assert log.target_id == student.id
    serialized = json.dumps(log.details or {})
    assert raw_token not in serialized
    assert _ADMIN_PW not in serialized


def test_password_reset_endpoint_is_rate_limited(client, db_session, monkeypatch):
    admin = _make_user(db_session, email="admin-rl@test.com", password=_ADMIN_PW, role=UserRole.admin)
    student = _make_user(db_session, email="student-rl@test.com", role=UserRole.aspirant)
    admin_cookies = _auth_cookie(admin, db_session)

    limiter.reset()
    monkeypatch.setattr(limiter, "enabled", True)
    try:
        statuses = [
            client.post(
                f"/admin/users/{student.id}/password-reset",
                json={"admin_password": "wrong-password"},
                cookies=admin_cookies,
            ).status_code
            for _ in range(6)
        ]
    finally:
        limiter.reset()
    assert statuses[:5] == [403] * 5
    assert statuses[5] == 429


def test_admin_mutations_write_audit_logs_atomically(client, db_session, monkeypatch):
    admin = _make_user(db_session, email="admin-audit@test.com", password=_ADMIN_PW, role=UserRole.admin)
    student = _make_user(db_session, email="student-audit@test.com", role=UserRole.user)
    cookies = _auth_cookie(admin, db_session)

    assert client.patch(f"/admin/users/{student.id}/role", json={"role": "aspirant"}, cookies=cookies).status_code == 200
    assert client.patch(f"/admin/users/{student.id}/status", json={"is_active": False}, cookies=cookies).status_code == 200

    test_resp = client.post(
        "/admin/tests",
        json={"title": "Audit Test", "duration_minutes": 30},
        cookies=cookies,
    )
    assert test_resp.status_code == 201
    test_id = test_resp.json()["id"]

    assert client.patch(f"/admin/tests/{test_id}", json={"title": "Audit Test v2"}, cookies=cookies).status_code == 200

    q_resp = client.post(
        f"/admin/tests/{test_id}/questions",
        json={
            "questions": [
                {
                    "question_type": "mcq",
                    "question_text": "What is 2+2?",
                    "options": ["3", "4", "5", "6"],
                    "correct_answer": "B",
                    "marks": 1,
                    "negative_marks": 0.33,
                }
            ]
        },
        cookies=cookies,
    )
    assert q_resp.status_code == 201
    q_id = db_session.query(Question).filter_by(test_id=test_id).one().id

    assert client.patch(
        f"/admin/tests/{test_id}/questions/{q_id}",
        json={
            "question_type": "mcq",
            "question_text": "What is 3+3?",
            "options": ["3", "6", "5", "7"],
            "correct_answer": "B",
            "marks": 1,
            "negative_marks": 0.33,
        },
        cookies=cookies,
    ).status_code == 200

    import_payload = json.dumps(
        {
            "questions": [
                {
                    "question_type": "nat",
                    "question_text": "Enter 7",
                    "correct_answer": "7",
                    "marks": 1,
                    "negative_marks": 0,
                }
            ]
        }
    ).encode("utf-8")
    assert (
        client.post(
            f"/admin/tests/{test_id}/questions/upload-file",
            files={"file": ("questions.json", io.BytesIO(import_payload), "application/json")},
            cookies=cookies,
        ).status_code
        == 201
    )

    monkeypatch.setattr(
        admin_questions,
        "upload_image",
        lambda *_args, **_kwargs: {
            "url": "https://res.cloudinary.com/demo/image/upload/v1/q.png",
            "secure_url": "https://res.cloudinary.com/demo/image/upload/v1/q.png",
            "public_id": "demo/q",
        },
    )
    monkeypatch.setattr(admin_questions, "delete_image", lambda _pid: True)
    assert (
        client.post(
            f"/admin/questions/{q_id}/image",
            params={"target": "question"},
            files={"image": ("img.png", io.BytesIO(_VALID_PNG), "image/png")},
            cookies=cookies,
        ).status_code
        == 200
    )
    assert (
        client.delete(
            f"/admin/questions/{q_id}/image",
            params={"target": "question"},
            cookies=cookies,
        ).status_code
        == 200
    )
    assert client.delete(f"/admin/tests/{test_id}/questions/{q_id}", cookies=cookies).status_code == 200
    assert client.delete(f"/admin/tests/{test_id}", cookies=cookies).status_code == 200

    actions = {row.action for row in db_session.query(AdminAuditLog).all()}
    assert {
        "user.role_updated",
        "user.status_updated",
        "test.created",
        "test.updated",
        "test.deleted",
        "question.added",
        "question.imported",
        "question.updated",
        "question.image_updated",
        "question.image_deleted",
        "question.deleted",
    }.issubset(actions)


def test_audit_log_rolls_back_when_mutation_commit_fails(client, db_session, monkeypatch):
    admin = _make_user(db_session, email="admin-rollback@test.com", role=UserRole.admin)
    student = _make_user(db_session, email="student-rollback@test.com", role=UserRole.user)
    cookies = _auth_cookie(admin, db_session)

    original_commit = db_session.commit
    fail_once = {"triggered": False}

    def failing_commit():
        if not fail_once["triggered"]:
            fail_once["triggered"] = True
            raise RuntimeError("boom")
        return original_commit()

    monkeypatch.setattr(db_session, "commit", failing_commit)
    with pytest.raises(RuntimeError, match="boom"):
        client.patch(
            f"/admin/users/{student.id}/role",
            json={"role": "aspirant"},
            cookies=cookies,
        )
    db_session.rollback()
    monkeypatch.setattr(db_session, "commit", original_commit)
    assert db_session.query(AdminAuditLog).count() == 0


# ── Item 10: Protected first-admin bootstrap ────────────────────────────────


def test_first_user_without_bootstrap_token_is_normal_user(client, db_session, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_BOOTSTRAP_TOKEN", "boot-secret-1234567890-abcdef12")
    resp = client.post(
        "/auth/register",
        json={"email": "regular@test.com", "full_name": "Regular", "password": _STRONG_PW},
    )
    assert resp.status_code == 200
    assert resp.json()["role"] == UserRole.user.value


def test_bootstrap_token_rules(client, db_session, monkeypatch):
    secret_token = "boot-secret-1234567890-abcdef12"

    # Unset server secret -> 403
    monkeypatch.setattr(settings, "ADMIN_BOOTSTRAP_TOKEN", "")
    assert (
        client.post(
            "/auth/register",
            json={
                "email": "a1@test.com",
                "full_name": "A1",
                "password": _STRONG_PW,
                "bootstrap_token": secret_token,
            },
        ).status_code
        == 403
    )

    # Mismatched token -> 403
    monkeypatch.setattr(settings, "ADMIN_BOOTSTRAP_TOKEN", secret_token)
    assert (
        client.post(
            "/auth/register",
            json={
                "email": "a2@test.com",
                "full_name": "A2",
                "password": _STRONG_PW,
                "bootstrap_token": "wrong-token",
            },
        ).status_code
        == 403
    )

    # Matching token when no admin exists -> admin
    first_admin = client.post(
        "/auth/register",
        json={
            "email": "first-admin@test.com",
            "full_name": "First Admin",
            "password": _STRONG_PW,
            "bootstrap_token": secret_token,
        },
    )
    assert first_admin.status_code == 200
    assert first_admin.json()["role"] == UserRole.admin.value

    # Matching token once an admin already exists -> permanently 403
    second_admin = client.post(
        "/auth/register",
        json={
            "email": "second-admin@test.com",
            "full_name": "Second Admin",
            "password": _STRONG_PW,
            "bootstrap_token": secret_token,
        },
    )
    assert second_admin.status_code == 403


# ── Item 11: Config validation, weak passwords, per-account login throttle ──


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


@pytest.mark.parametrize("weak_pw", ["password123", "qwerty123", "short1", "alice12345"])
def test_register_and_reset_reject_weak_passwords(client, db_session, weak_pw):
    admin = _make_user(db_session, email="admin-pw@test.com", role=UserRole.admin)
    student = _make_user(db_session, email="alice@test.com", role=UserRole.aspirant)

    reg_resp = client.post(
        "/auth/register",
        json={"email": "alice@test.com", "full_name": "Alice", "password": weak_pw},
    )
    assert reg_resp.status_code == 400

    token = generate_reset_token()
    db_session.add(
        PasswordResetToken(
            user_id=student.id,
            created_by=admin.id,
            token_hash=hash_reset_token(token),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=15),
        )
    )
    db_session.commit()
    reset_resp = client.post("/auth/reset-password", json={"token": token, "password": weak_pw})
    assert reset_resp.status_code == 400


def test_per_account_login_throttle_applies_uniformly_and_resets_on_success(client, db_session):
    _make_user(db_session, email="target@test.com", password=_STRONG_PW, role=UserRole.aspirant)

    for idx in range(10):
        email = "TARGET@test.com" if idx % 2 else "target@test.com"
        resp = client.post("/auth/login", json={"email": email, "password": "WrongPassword#1"})
        assert resp.status_code == 401

    blocked_existing = client.post(
        "/auth/login",
        json={"email": "target@test.com", "password": _STRONG_PW},
    )
    assert blocked_existing.status_code == 429
    assert int(blocked_existing.headers["retry-after"]) > 0

    # Unknown account behaves identically (no account enumeration).
    for _ in range(10):
        resp = client.post("/auth/login", json={"email": "ghost@test.com", "password": "WrongPassword#1"})
        assert resp.status_code == 401
    blocked_unknown = client.post("/auth/login", json={"email": "GHOST@test.com", "password": "WrongPassword#1"})
    assert blocked_unknown.status_code == 429
    assert int(blocked_unknown.headers["retry-after"]) > 0

    # Once throttle clears and user succeeds, counter resets cleanly.
    login_account_throttle.clear_all()
    for _ in range(5):
        assert client.post("/auth/login", json={"email": "target@test.com", "password": "WrongPassword#1"}).status_code == 401
    assert client.post("/auth/login", json={"email": "target@test.com", "password": _STRONG_PW}).status_code == 200
    for _ in range(10):
        assert client.post("/auth/login", json={"email": "target@test.com", "password": "WrongPassword#1"}).status_code == 401


# ── Item 15: Enum validation, schema bounds, docs/uploads gating ────────────


def test_role_update_rejects_invalid_enum_with_422(client, db_session):
    admin = _make_user(db_session, email="admin-enum@test.com", role=UserRole.admin)
    student = _make_user(db_session, email="student-enum@test.com", role=UserRole.user)
    cookies = _auth_cookie(admin, db_session)

    resp = client.patch(
        f"/admin/users/{student.id}/role",
        json={"role": "superadmin"},
        cookies=cookies,
    )
    assert resp.status_code == 422


def test_admin_schemas_reject_unbounded_fields_with_422(client, db_session):
    admin = _make_user(db_session, email="admin-bounds@test.com", role=UserRole.admin)
    cookies = _auth_cookie(admin, db_session)

    assert (
        client.post(
            "/admin/tests",
            json={"title": "x" * 501, "duration_minutes": 30},
            cookies=cookies,
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/admin/tests",
            json={"title": "Too Long", "duration_minutes": 361},
            cookies=cookies,
        ).status_code
        == 422
    )
    created = client.post(
        "/admin/tests",
        json={"title": "Valid Bounds Test", "duration_minutes": 30},
        cookies=cookies,
    )
    assert created.status_code == 201
    test_id = created.json()["id"]

    assert (
        client.post(
            f"/admin/tests/{test_id}/questions",
            json={
                "questions": [
                    {
                        "question_type": "mcq",
                        "question_text": "q" * 20001,
                        "options": ["a", "b"],
                        "correct_answer": "A",
                        "marks": 1,
                        "negative_marks": 0,
                    }
                ]
            },
            cookies=cookies,
        ).status_code
        == 422
    )


def test_docs_csp_skip_follows_enable_api_docs_not_frontend_url(client, monkeypatch):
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
    assert all(getattr(route, "path", None) != "/uploads" for route in fastapi_app.routes)


def test_password_reset_clears_account_login_throttle(client, db_session):
    admin = _make_user(db_session, email="admin-unlock@test.com", password=_ADMIN_PW, role=UserRole.admin)
    student = _make_user(db_session, email="locked@test.com", password=_STRONG_PW, role=UserRole.aspirant)

    for _ in range(10):
        assert (
            client.post(
                "/auth/login",
                json={"email": student.email, "password": "WrongPassword#1"},
            ).status_code
            == 401
        )
    assert (
        client.post(
            "/auth/login",
            json={"email": student.email, "password": _STRONG_PW},
        ).status_code
        == 429
    )

    token = generate_reset_token()
    db_session.add(
        PasswordResetToken(
            user_id=student.id,
            created_by=admin.id,
            token_hash=hash_reset_token(token),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=15),
        )
    )
    db_session.commit()

    new_pw = "FreshKey#2026!"
    assert (
        client.post(
            "/auth/reset-password",
            json={"token": token, "password": new_pw},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/auth/login",
            json={"email": student.email, "password": new_pw},
        ).status_code
        == 200
    )


def test_password_reset_rejects_multibyte_admin_password_over_72_bytes(client, db_session):
    admin = _make_user(db_session, email="admin-bytes@test.com", password=_ADMIN_PW, role=UserRole.admin)
    student = _make_user(db_session, email="student-bytes@test.com", role=UserRole.aspirant)
    cookies = _auth_cookie(admin, db_session)

    # 25 four-byte emojis = 25 chars (under max_length=72) but 100 UTF-8 bytes.
    resp = client.post(
        f"/admin/users/{student.id}/password-reset",
        json={"admin_password": "🔒" * 25},
        cookies=cookies,
    )
    assert resp.status_code == 422
