"""Tests for first-admin bootstrap gating, weak-password screening, and per-account login throttle."""

from datetime import datetime, timedelta, timezone

import pytest

from app.core.config import settings
from app.core.limiter import login_account_throttle
from app.core.security import generate_reset_token, hash_reset_token
from app.models.models import PasswordResetToken, UserRole

from .auth_fixtures import STRONG_PW, client, db_session, make_user

__all__ = ["client", "db_session"]


def test_first_user_without_bootstrap_token_is_normal_user(client, db_session, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_BOOTSTRAP_TOKEN", "boot-secret-1234567890-abcdef12")
    resp = client.post(
        "/auth/register",
        json={"email": "regular@test.com", "full_name": "Regular", "password": STRONG_PW},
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
                "password": STRONG_PW,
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
                "password": STRONG_PW,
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
            "password": STRONG_PW,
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
            "password": STRONG_PW,
            "bootstrap_token": secret_token,
        },
    )
    assert second_admin.status_code == 403


@pytest.mark.parametrize("weak_pw", ["password123", "qwerty123", "short1", "alice12345"])
def test_register_and_reset_reject_weak_passwords(client, db_session, weak_pw):
    admin = make_user(db_session, email="admin-pw@test.com", role=UserRole.admin)
    student = make_user(db_session, email="alice@test.com", role=UserRole.aspirant)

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
    make_user(db_session, email="target@test.com", password=STRONG_PW, role=UserRole.aspirant)

    for idx in range(10):
        email = "TARGET@test.com" if idx % 2 else "target@test.com"
        resp = client.post("/auth/login", json={"email": email, "password": "WrongPassword#1"})
        assert resp.status_code == 401

    blocked_existing = client.post(
        "/auth/login",
        json={"email": "target@test.com", "password": STRONG_PW},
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
    assert client.post("/auth/login", json={"email": "target@test.com", "password": STRONG_PW}).status_code == 200
    for _ in range(10):
        assert client.post("/auth/login", json={"email": "target@test.com", "password": "WrongPassword#1"}).status_code == 401
