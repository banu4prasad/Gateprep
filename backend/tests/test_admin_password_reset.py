"""Tests for admin password reset re-auth, fragment URLs, rate limits, and throttle unlocking."""

from datetime import datetime, timedelta, timezone
import json
from urllib.parse import parse_qs, urlparse

from app.core.limiter import limiter
from app.core.security import generate_reset_token, hash_reset_token
from app.models.models import AdminAuditLog, PasswordResetToken, UserRole

from .auth_fixtures import (
    ADMIN_PW,
    STRONG_PW,
    auth_cookie,
    client,
    db_session,
    make_user,
)

__all__ = ["client", "db_session"]


def test_password_reset_requires_admin_reauth_and_logs_without_secrets(client, db_session):
    admin = make_user(db_session, email="admin-reset@test.com", password=ADMIN_PW, role=UserRole.admin)
    student = make_user(db_session, email="student-reset@test.com", role=UserRole.aspirant)
    admin_cookies = auth_cookie(admin, db_session)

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
        json={"admin_password": ADMIN_PW},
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
    assert ADMIN_PW not in serialized


def test_password_reset_endpoint_is_rate_limited(client, db_session, monkeypatch):
    admin = make_user(db_session, email="admin-rl@test.com", password=ADMIN_PW, role=UserRole.admin)
    student = make_user(db_session, email="student-rl@test.com", role=UserRole.aspirant)
    admin_cookies = auth_cookie(admin, db_session)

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


def test_password_reset_clears_account_login_throttle(client, db_session):
    admin = make_user(db_session, email="admin-unlock@test.com", password=ADMIN_PW, role=UserRole.admin)
    student = make_user(db_session, email="locked@test.com", password=STRONG_PW, role=UserRole.aspirant)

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
            json={"email": student.email, "password": STRONG_PW},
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
    admin = make_user(db_session, email="admin-bytes@test.com", password=ADMIN_PW, role=UserRole.admin)
    student = make_user(db_session, email="student-bytes@test.com", role=UserRole.aspirant)
    cookies = auth_cookie(admin, db_session)

    # 25 four-byte emojis = 25 chars (under max_length=72) but 100 UTF-8 bytes.
    resp = client.post(
        f"/admin/users/{student.id}/password-reset",
        json={"admin_password": "🔒" * 25},
        cookies=cookies,
    )
    assert resp.status_code == 422
