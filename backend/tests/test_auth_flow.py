from datetime import datetime, timezone
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from app.core.database import Base, get_db
from app.main import app as fastapi_app
from app.models.models import User, UserRole
from app.core.security import hash_password, create_access_token, decode_token
from app.core.config import settings
from app.api.routes import auth as auth_routes
from app.api.routes.auth import _lock_registration_bootstrap

@pytest.fixture
def db_session():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    yield session
    session.close()

@pytest.fixture
def client(db_session):
    def override():
        try:
            yield db_session
        finally:
            pass
    fastapi_app.dependency_overrides[get_db] = override
    with TestClient(fastapi_app, base_url="https://testserver") as c:
        yield c
    fastapi_app.dependency_overrides.clear()

def test_register_first_user_becomes_admin_with_bootstrap_token(client, db_session, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_BOOTSTRAP_TOKEN", "bootstrap-secret-1234567890-abcdef12")
    response = client.post("/auth/register", json={
        "email": "admin@test.com",
        "full_name": "Admin User",
        "password": "StrongP@ss99",
        "bootstrap_token": "bootstrap-secret-1234567890-abcdef12",
    })
    assert response.status_code == 200
    assert response.json()["role"] == UserRole.admin.value


def test_registration_bootstrap_lock_restarts_after_implicit_sqlite_transaction(
    db_session,
):
    db_session.query(User).count()

    _lock_registration_bootstrap(db_session)

    user = User(
        email="locked@test.com",
        full_name="Locked User",
        hashed_password=hash_password("StrongP@ss99"),
        role=UserRole.admin,
    )
    db_session.add(user)
    db_session.commit()

    assert db_session.query(User).filter(User.email == "locked@test.com").one()


def test_register_second_user_becomes_user(client, db_session):
    client.post("/auth/register", json={"email": "first@test.com", "full_name": "First", "password": "StrongP@ss99"})
    response = client.post("/auth/register", json={
        "email": "user@test.com",
        "full_name": "Regular User",
        "password": "StrongP@ss99"
    })
    assert response.status_code == 200
    assert response.json()["role"] == UserRole.user.value

def test_login_successful(client, db_session):
    client.post("/auth/register", json={"email": "test@test.com", "full_name": "Test", "password": "StrongP@ss99"})
    response = client.post("/auth/login", json={"email": "test@test.com", "password": "StrongP@ss99"})
    assert response.status_code == 200
    assert "access_token" in response.cookies

def test_login_wrong_password(client, db_session):
    client.post("/auth/register", json={"email": "test@test.com", "full_name": "Test", "password": "StrongP@ss99"})
    response = client.post("/auth/login", json={"email": "test@test.com", "password": "wrongpassword"})
    assert response.status_code == 401

def test_unknown_user_login_verifies_dummy_password(monkeypatch):
    verification_calls = []

    def record_verify(password, hashed_password):
        verification_calls.append((password, hashed_password))
        return False

    monkeypatch.setattr(auth_routes, "verify_password", record_verify)

    assert not auth_routes._is_valid_credentials(None, "wrongpassword")
    assert verification_calls == [
        ("wrongpassword", auth_routes.DUMMY_PASSWORD_HASH)
    ]

def test_login_inactive_user(client, db_session):
    user = User(email="inactive@test.com", full_name="Inactive", hashed_password=hash_password("StrongP@ss99"), role=UserRole.user, is_active=False)
    db_session.add(user)
    db_session.commit()
    response = client.post("/auth/login", json={"email": "inactive@test.com", "password": "StrongP@ss99"})
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid email or password"

def test_protected_route_access(client, db_session):
    client.post("/auth/register", json={"email": "test@test.com", "full_name": "Test", "password": "StrongP@ss99"})
    client.post("/auth/login", json={"email": "test@test.com", "password": "StrongP@ss99"})
    response = client.get("/auth/me")
    assert response.status_code == 200
    assert response.json()["email"] == "test@test.com"

def test_protected_route_without_cookie(client, db_session):
    response = client.get("/auth/me")
    assert response.status_code == 401


def test_protected_route_rejects_garbage_token(client):
    client.cookies.set(settings.AUTH_COOKIE_NAME, "not-a-jwt")
    response = client.get("/auth/me")
    assert response.status_code == 401


def test_logout_flow(client, db_session):
    client.post("/auth/register", json={"email": "test@test.com", "full_name": "Test", "password": "StrongP@ss99"})
    client.post("/auth/login", json={"email": "test@test.com", "password": "StrongP@ss99"})
    response = client.post("/auth/logout")
    assert response.status_code == 200
    me_response = client.get("/auth/me")
    assert me_response.status_code == 401
    
def test_stale_session_is_rejected(client, db_session):
    user = User(email="stale@test.com", full_name="Stale", hashed_password=hash_password("StrongP@ss99"), role=UserRole.user, is_active=True, current_session_id="session-A", session_started_at=datetime.now(timezone.utc))
    db_session.add(user)
    db_session.commit()
    token = create_access_token({"sub": str(user.id), "role": user.role.value, "sid": "session-B", "auth": "cookie"})
    client.cookies.set(settings.AUTH_COOKIE_NAME, token)
    response = client.get("/auth/me")
    assert response.status_code == 401

def test_login_rotates_session_invalidating_previous_token(client, db_session):
    client.post("/auth/register", json={"email": "rotate@test.com", "full_name": "Rotate", "password": "StrongP@ss99"})
    first_login = client.post("/auth/login", json={"email": "rotate@test.com", "password": "StrongP@ss99"})
    assert first_login.status_code == 200
    first_cookie = client.cookies.get(settings.AUTH_COOKIE_NAME)
    assert first_cookie is not None
    first_session = decode_token(first_cookie)["sid"]

    # Second login must rotate the session id, invalidating the first token.
    client.cookies.clear()
    second_login = client.post("/auth/login", json={"email": "rotate@test.com", "password": "StrongP@ss99"})
    assert second_login.status_code == 200
    second_cookie = client.cookies.get(settings.AUTH_COOKIE_NAME)
    assert second_cookie is not None
    second_session = decode_token(second_cookie)["sid"]

    assert first_session != second_session

    user = db_session.query(User).filter(User.email == "rotate@test.com").one()
    assert user.current_session_id == second_session

    # Replaying the first (now stale) cookie must be rejected.
    legacy_response = client.get(
        "/auth/me",
        headers={"Cookie": f"{settings.AUTH_COOKIE_NAME}={first_cookie}"},
    )
    assert legacy_response.status_code == 401

def test_failed_token_issuance_rolls_session_forward(client, db_session, monkeypatch):
    """If token issuance fails after the DB commit, create_token_for_user must rotate
    the session id again so the user is not silently logged out from their old session."""
    from app.api.routes import auth as auth_module

    client.post("/auth/register", json={"email": "rollback@test.com", "full_name": "Rollback", "password": "StrongP@ss99"})
    initial_login = client.post("/auth/login", json={"email": "rollback@test.com", "password": "StrongP@ss99"})
    assert initial_login.status_code == 200
    initial_cookie = client.cookies.get(settings.AUTH_COOKIE_NAME)
    initial_session = decode_token(initial_cookie)["sid"]

    def _boom(user, session_id):
        raise RuntimeError("simulated jwt failure")

    monkeypatch.setattr(auth_module, "create_token_for_session", _boom)

    with pytest.raises(RuntimeError):
        client.post("/auth/login", json={"email": "rollback@test.com", "password": "StrongP@ss99"})

    # The user must not still be pinned to the prior session (which would leave
    # them with a working session even though login just raised).
    state = db_session.query(User).filter(User.email == "rollback@test.com").one()
    assert state.current_session_id is not None
    assert state.current_session_id != initial_session

    # The previous, legitimate token now has a different (or null) sid in the DB
    # and must therefore be rejected.
    db_session.expire_all()
    legacy = client.get(
        "/auth/me",
        headers={"Cookie": f"{settings.AUTH_COOKIE_NAME}={initial_cookie}"},
    )
    assert legacy.status_code == 401


@pytest.mark.parametrize("bad_name", ["", "   ", "\t\n ", "a" * 101])
def test_register_rejects_invalid_full_name(client, db_session, bad_name):
    response = client.post(
        "/auth/register",
        json={
            "email": "invalidname@test.com",
            "full_name": bad_name,
            "password": "StrongP@ss99",
        },
    )
    assert response.status_code == 422


def test_register_strips_full_name_and_allows_100_chars(client, db_session):
    response = client.post(
        "/auth/register",
        json={
            "email": "bob@test.com",
            "full_name": "  Bob  ",
            "password": "StrongP@ss99",
        },
    )
    assert response.status_code == 200
    assert response.json()["full_name"] == "Bob"
    user = db_session.query(User).filter(User.email == "bob@test.com").one()
    assert user.full_name == "Bob"

    max_name = "a" * 100
    max_response = client.post(
        "/auth/register",
        json={
            "email": "maxname@test.com",
            "full_name": max_name,
            "password": "StrongP@ss99",
        },
    )
    assert max_response.status_code == 200
    assert max_response.json()["full_name"] == max_name


def test_auth_response_models_in_openapi_and_me_shape(client, db_session):
    schema = fastapi_app.openapi()
    me_ref = schema["paths"]["/auth/me"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert me_ref == "#/components/schemas/MeResponse"
    me_schema = schema["components"]["schemas"]["MeResponse"]
    assert set(me_schema["required"]) == {
        "id",
        "email",
        "role",
        "full_name",
        "is_active",
        "profile_photo",
        "created_at",
    }
    assert "type" in me_schema["properties"]["created_at"]
    assert me_schema["properties"]["created_at"]["type"] == "string"

    logout_schema_ref = schema["paths"]["/auth/logout"]["post"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    reset_schema_ref = schema["paths"]["/auth/reset-password"]["post"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert logout_schema_ref.startswith("#/components/schemas/")
    assert reset_schema_ref.startswith("#/components/schemas/")

    client.post("/auth/register", json={"email": "me@test.com", "full_name": "Me User", "password": "StrongP@ss99"})
    me_resp = client.get("/auth/me")
    assert me_resp.status_code == 200
    assert set(me_resp.json().keys()) == {
        "id",
        "email",
        "full_name",
        "role",
        "is_active",
        "profile_photo",
        "created_at",
    }
    assert isinstance(me_resp.json()["created_at"], str)

    logout_resp = client.post("/auth/logout")
    assert logout_resp.status_code == 200
    assert logout_resp.json() == {"message": "Logged out"}


def test_register_normalizes_email_and_allows_case_insensitive_login(client, db_session):
    reg_resp = client.post(
        "/auth/register",
        json={
            "email": "Alice@Test.com",
            "full_name": "Alice",
            "password": "StrongP@ss99",
        },
    )
    assert reg_resp.status_code == 200
    assert reg_resp.json()["email"] == "alice@test.com"

    user = db_session.query(User).one()
    assert user.email == "alice@test.com"

    client.cookies.clear()
    lower_login = client.post(
        "/auth/login",
        json={"email": "alice@test.com", "password": "StrongP@ss99"},
    )
    assert lower_login.status_code == 200
    assert lower_login.json()["email"] == "alice@test.com"

    client.cookies.clear()
    upper_login = client.post(
        "/auth/login",
        json={"email": "ALICE@TEST.COM", "password": "StrongP@ss99"},
    )
    assert upper_login.status_code == 200
    assert upper_login.json()["email"] == "alice@test.com"


def test_register_rejects_duplicate_email_with_different_casing(client, db_session):
    first = client.post(
        "/auth/register",
        json={
            "email": "Alice@Test.com",
            "full_name": "Alice",
            "password": "StrongP@ss99",
        },
    )
    assert first.status_code == 200

    for duplicate_email in ("alice@test.com", "ALICE@test.com"):
        dup_resp = client.post(
            "/auth/register",
            json={
                "email": duplicate_email,
                "full_name": "Another Alice",
                "password": "StrongP@ss99",
            },
        )
        assert dup_resp.status_code == 400
        assert (
            dup_resp.json()["detail"]
            == "Unable to create account. Please try a different email."
        )

    assert db_session.query(User).count() == 1


def test_user_model_enforces_case_insensitive_unique_email_index(db_session):
    db_session.add(
        User(
            email="Direct@Test.com",
            full_name="Direct One",
            hashed_password=hash_password("StrongP@ss99"),
            role=UserRole.user,
        )
    )
    db_session.commit()

    db_session.add(
        User(
            email="direct@test.com",
            full_name="Direct Two",
            hashed_password=hash_password("StrongP@ss99"),
            role=UserRole.user,
        )
    )
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_login_and_register_record_trusted_real_client_ip(
    client, db_session, monkeypatch
):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "proxy-secret-123")

    reg_resp = client.post(
        "/auth/register",
        json={
            "email": "ipcheck@test.com",
            "full_name": "IP Check",
            "password": "StrongP@ss99",
        },
        headers={
            "x-proxy-secret": "proxy-secret-123",
            "x-client-ip": "198.51.100.77",
            "x-forwarded-for": "198.51.100.77, 76.76.21.21",
        },
    )
    assert reg_resp.status_code == 200
    user = db_session.query(User).filter(User.email == "ipcheck@test.com").one()
    assert user.current_ip == "198.51.100.77"

    login_resp = client.post(
        "/auth/login",
        json={"email": "ipcheck@test.com", "password": "StrongP@ss99"},
        headers={
            "x-proxy-secret": "wrong-secret",
            "x-client-ip": "198.51.100.99",
            "x-forwarded-for": "198.51.100.99, 76.76.21.21",
        },
    )
    assert login_resp.status_code == 200
    db_session.refresh(user)
    assert user.current_ip == "76.76.21.21"

    ipv6_resp = client.post(
        "/auth/login",
        json={"email": "ipcheck@test.com", "password": "StrongP@ss99"},
        headers={
            "x-proxy-secret": "proxy-secret-123",
            "x-client-ip": "2001:0db8:abcd:1234:cafe:babe:0000:0099",
        },
    )
    assert ipv6_resp.status_code == 200
    db_session.refresh(user)
    assert user.current_ip == "2001:db8:abcd:1234:cafe:babe:0:99"

    invalid_xff_resp = client.post(
        "/auth/login",
        json={"email": "ipcheck@test.com", "password": "StrongP@ss99"},
        headers={"x-forwarded-for": "198.51.100.99, not-an-ip"},
    )
    assert invalid_xff_resp.status_code == 200
    db_session.refresh(user)
    # TestClient sets client.host="testclient", which also fails ipaddress parsing -> 127.0.0.1.
    assert user.current_ip == "127.0.0.1"
