"""Shared SQLite test client and user/cookie helpers for security test modules."""

from datetime import datetime, timezone
import secrets

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.core.database import Base, get_db
from app.core.security import create_access_token, hash_password
from app.main import app as fastapi_app
from app.models.models import User, UserRole

STRONG_PW = "StrongP@ss99!"
ADMIN_PW = "AdminR3auth#99"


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


def make_user(
    db_session,
    *,
    email: str,
    password: str = STRONG_PW,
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


def auth_cookie(
    user: User, db_session, *, started_at: datetime | None = None
) -> dict[str, str]:
    session_id = secrets.token_hex(32)
    user.current_session_id = session_id
    user.session_started_at = (
        started_at if started_at is not None else datetime.now(timezone.utc)
    )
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
