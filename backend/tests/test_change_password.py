from datetime import datetime, timedelta, timezone
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.routes import auth as auth_routes
from app.core.config import settings
from app.core.database import Base, get_db
from app.core.limiter import limiter, login_account_throttle
from app.core.security import (
    generate_reset_token,
    hash_password,
    hash_reset_token,
)
from app.models.models import PasswordResetToken, User, UserRole


class ChangePasswordTests(unittest.TestCase):
    def setUp(self):
        self.original_cookie_secure = settings.AUTH_COOKIE_SECURE
        self.original_limiter_enabled = limiter.enabled
        settings.AUTH_COOKIE_SECURE = True
        limiter.enabled = False
        login_account_throttle.clear_all()
        self.addCleanup(self._restore_state)

        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.SessionLocal = sessionmaker(bind=self.engine)

        db = self.SessionLocal()
        try:
            user = User(
                email="student@example.com",
                full_name="Student User",
                hashed_password=hash_password("OldPass#2026!"),
                role=UserRole.aspirant,
                is_active=True,
            )
            passwordless = User(
                email="oauth@example.com",
                full_name="OAuth User",
                hashed_password=None,
                role=UserRole.aspirant,
                is_active=True,
            )
            db.add_all([user, passwordless])
            db.commit()
            db.refresh(user)
            db.refresh(passwordless)
            self.user_id = user.id
            self.passwordless_id = passwordless.id
        finally:
            db.close()

        app = FastAPI()
        app.include_router(auth_routes.router)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_get_db
        self.app = app
        self.client_a = TestClient(app, base_url="https://testserver")
        self.client_b = TestClient(app, base_url="https://testserver")
        self.anon_client = TestClient(app, base_url="https://testserver")

    def _restore_state(self):
        settings.AUTH_COOKIE_SECURE = self.original_cookie_secure
        limiter.enabled = self.original_limiter_enabled
        login_account_throttle.clear_all()

    def _login(self, client: TestClient, email: str, password: str) -> str:
        res = client.post("/auth/login", json={"email": email, "password": password})
        self.assertEqual(res.status_code, 200, res.text)
        cookie = client.cookies.get(settings.AUTH_COOKIE_NAME)
        self.assertIsNotNone(cookie)
        return cookie or ""

    def test_requires_authentication(self):
        res = self.anon_client.post(
            "/auth/change-password",
            json={"current_password": "OldPass#2026!", "new_password": "NewPass#2026!"},
        )
        self.assertEqual(res.status_code, 401)

    def test_rejects_wrong_current_password_without_rotating_session(self):
        old_cookie = self._login(self.client_a, "student@example.com", "OldPass#2026!")

        res = self.client_a.post(
            "/auth/change-password",
            json={"current_password": "WrongPass#1!", "new_password": "NewPass#2026!"},
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("Current password is incorrect", res.json()["detail"])

        # Existing cookie still works
        me_res = self.client_a.get("/auth/me")
        self.assertEqual(me_res.status_code, 200)
        self.assertEqual(self.client_a.cookies.get(settings.AUTH_COOKIE_NAME), old_cookie)

    def test_rejects_passwordless_account_cleanly(self):
        db = self.SessionLocal()
        try:
            user = db.query(User).filter(User.id == self.passwordless_id).one()
            token = auth_routes.create_token_for_user(user, db)
        finally:
            db.close()

        self.client_a.cookies.set(settings.AUTH_COOKIE_NAME, token)
        res = self.client_a.post(
            "/auth/change-password",
            json={"current_password": "OldPass#2026!", "new_password": "NewPass#2026!"},
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("not available", res.json()["detail"].lower())

    def test_rejects_overlong_bcrypt_current_password(self):
        self._login(self.client_a, "student@example.com", "OldPass#2026!")
        res = self.client_a.post(
            "/auth/change-password",
            json={"current_password": "a" * 73, "new_password": "NewPass#2026!"},
        )
        self.assertEqual(res.status_code, 422)

    def test_rejects_same_password_and_weak_passwords(self):
        self._login(self.client_a, "student@example.com", "OldPass#2026!")

        same_res = self.client_a.post(
            "/auth/change-password",
            json={"current_password": "OldPass#2026!", "new_password": "OldPass#2026!"},
        )
        self.assertEqual(same_res.status_code, 400)
        self.assertIn("different", same_res.json()["detail"].lower())

        for weak in ("short1", "password123", "my-student-pass!"):
            res = self.client_a.post(
                "/auth/change-password",
                json={"current_password": "OldPass#2026!", "new_password": weak},
            )
            self.assertEqual(res.status_code, 400, f"Expected 400 for {weak!r}")

    def test_success_rotates_session_revokes_other_cookie_consumes_tokens_and_resets_throttle(self):
        old_cookie = self._login(self.client_a, "student@example.com", "OldPass#2026!")
        # Simulate an older session start and a previous grace session, plus an unused reset token.
        stale_start = datetime.now(timezone.utc) - timedelta(days=10)
        db = self.SessionLocal()
        try:
            user = db.query(User).filter(User.id == self.user_id).one()
            user.session_started_at = stale_start
            user.previous_session_id = "legacy-grace-sid"
            user.previous_session_expires_at = datetime.now(timezone.utc) + timedelta(minutes=5)
            raw_token = generate_reset_token()
            db.add(
                PasswordResetToken(
                    user_id=user.id,
                    created_by=user.id,
                    token_hash=hash_reset_token(raw_token),
                    expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
                )
            )
            db.commit()
            old_sid = user.current_session_id
        finally:
            db.close()

        # Lock account throttle beforehand to confirm change-password resets it.
        for _ in range(10):
            login_account_throttle.record_failure("student@example.com")
        self.assertGreater(login_account_throttle.check_blocked("student@example.com"), 0)

        self.client_b.cookies.set(settings.AUTH_COOKIE_NAME, old_cookie)

        res = self.client_a.post(
            "/auth/change-password",
            json={"current_password": "OldPass#2026!", "new_password": "FreshKey#2026!"},
        )
        self.assertEqual(res.status_code, 200, res.text)
        new_cookie = self.client_a.cookies.get(settings.AUTH_COOKIE_NAME)
        self.assertIsNotNone(new_cookie)
        self.assertNotEqual(new_cookie, old_cookie)

        # Current device stays signed in via rotated cookie.
        self.assertEqual(self.client_a.get("/auth/me").status_code, 200)

        # Old device cookie is revoked immediately (no grace window).
        self.assertEqual(self.client_b.get("/auth/me").status_code, 401)
        self.assertEqual(self.client_b.post("/auth/refresh").status_code, 401)

        # Check DB state: rotated SID, fresh session_started_at, cleared grace fields, consumed token.
        db = self.SessionLocal()
        try:
            user = db.query(User).filter(User.id == self.user_id).one()
            self.assertNotEqual(user.current_session_id, old_sid)
            self.assertIsNone(user.previous_session_id)
            self.assertIsNone(user.previous_session_expires_at)
            started_at = user.session_started_at
            self.assertIsNotNone(started_at)
            assert started_at is not None
            if started_at.tzinfo is None:
                started_at = started_at.replace(tzinfo=timezone.utc)
            self.assertGreater(started_at, stale_start + timedelta(days=9))

            unused_tokens = (
                db.query(PasswordResetToken)
                .filter(
                    PasswordResetToken.user_id == user.id,
                    PasswordResetToken.used_at.is_(None),
                )
                .count()
            )
            self.assertEqual(unused_tokens, 0)
        finally:
            db.close()

        # Throttle cleared -> login with new password works immediately, old fails.
        self.assertEqual(login_account_throttle.check_blocked("student@example.com"), 0)
        self.assertEqual(
            self.anon_client.post(
                "/auth/login",
                json={"email": "student@example.com", "password": "OldPass#2026!"},
            ).status_code,
            401,
        )
        self.assertEqual(
            self.anon_client.post(
                "/auth/login",
                json={"email": "student@example.com", "password": "FreshKey#2026!"},
            ).status_code,
            200,
        )
