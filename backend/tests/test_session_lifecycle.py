"""Tests for absolute session lifetime, refresh rotation grace window, and reset revocation."""

from datetime import datetime, timedelta, timezone
import secrets

from app.core.config import settings
from app.core.security import (
    ABSOLUTE_SESSION_LIFETIME,
    SESSION_ROTATION_GRACE_PERIOD,
    create_access_token,
    decode_token,
    generate_reset_token,
    hash_reset_token,
)
from app.models.models import PasswordResetToken, UserRole

from .auth_fixtures import (
    ADMIN_PW,
    STRONG_PW,
    auth_cookie,
    client,
    db_session,
    make_user,
)

__all__ = ["client", "db_session"]


def test_session_past_14_day_absolute_lifetime_rejected_by_deps_and_refresh(client, db_session):
    user = make_user(db_session, email="expired-session@test.com")
    expired_start = datetime.now(timezone.utc) - ABSOLUTE_SESSION_LIFETIME - timedelta(seconds=5)
    cookies = auth_cookie(user, db_session, started_at=expired_start)

    assert client.get("/auth/me", cookies=cookies).status_code == 401
    assert client.post("/auth/refresh", cookies=cookies).status_code == 401


def test_missing_session_started_at_fails_closed(client, db_session):
    user = make_user(db_session, email="null-start@test.com")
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
    user = make_user(db_session, email="grace@test.com")
    login_resp = client.post(
        "/auth/login",
        json={"email": "grace@test.com", "password": STRONG_PW},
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
    admin = make_user(db_session, email="admin-clear@test.com", password=ADMIN_PW, role=UserRole.admin)
    student = make_user(db_session, email="student-clear@test.com", role=UserRole.aspirant)
    login = client.post("/auth/login", json={"email": student.email, "password": STRONG_PW})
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
