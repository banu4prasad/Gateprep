from datetime import datetime, timezone
import pytest
import secrets
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.main import app as fastapi_app
from app.models.models import User, UserRole, TestSeries, Test, TestAttempt, TestStatus, Question
from app.core.security import create_access_token
from app.core.config import settings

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

def _auth_cookie(user, db_session):
    session_id = secrets.token_hex(32)
    user.current_session_id = session_id
    user.session_started_at = datetime.now(timezone.utc)
    db_session.commit()
    token = create_access_token({"sub": str(user.id), "role": user.role.value if hasattr(user.role, 'value') else user.role, "sid": session_id, "auth": "cookie"})
    return {settings.AUTH_COOKIE_NAME: token}

@pytest.fixture
def admin_user(db_session):
    user = User(email="admin_series@test.com", hashed_password="pw", role=UserRole.admin, full_name="Admin User")
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user

@pytest.fixture
def aspirant_user(db_session):
    user = User(email="aspirant_series@test.com", hashed_password="pw", role=UserRole.aspirant, full_name="Aspirant User")
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user

@pytest.fixture
def sample_series(db_session, admin_user):
    series = TestSeries(title="Test Series 1", description="Desc 1", created_by=admin_user.id)
    db_session.add(series)
    db_session.commit()
    db_session.refresh(series)
    
    # Add some tests to this series
    test1 = Test(title="Test 1", series_id=series.id, is_published=True, duration_minutes=60, total_marks=100, created_by=admin_user.id, series_order=1)
    test2 = Test(title="Test 2", series_id=series.id, is_published=True, duration_minutes=60, total_marks=100, created_by=admin_user.id, series_order=2)
    test3 = Test(title="Unpublished Test", series_id=series.id, is_published=False, duration_minutes=60, total_marks=100, created_by=admin_user.id, series_order=3)
    db_session.add_all([test1, test2, test3])
    db_session.commit()
    
    return series

def test_list_series_unauthenticated(client, db_session, sample_series):
    resp = client.get("/series")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["title"] == "Test Series 1"
    assert data[0]["test_count"] == 2  # Only published tests are counted
    assert data[0]["completed_count"] == 0

def test_list_series_authenticated(client, db_session, sample_series, aspirant_user):
    # Add a completed attempt for the aspirant
    test1 = db_session.query(Test).filter_by(title="Test 1").first()
    attempt = TestAttempt(user_id=aspirant_user.id, test_id=test1.id, status=TestStatus.submitted, score=10.0)
    db_session.add(attempt)
    db_session.commit()
    
    resp = client.get("/series", cookies=_auth_cookie(aspirant_user, db_session))
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["completed_count"] == 1

def test_get_series_tests_unauthenticated(client, sample_series):
    resp = client.get(f"/series/{sample_series.id}/tests")
    assert resp.status_code == 401

def test_get_series_tests_authenticated(client, db_session, sample_series, aspirant_user):
    # Add attempt
    test1 = db_session.query(Test).filter_by(title="Test 1").first()
    attempt = TestAttempt(user_id=aspirant_user.id, test_id=test1.id, status=TestStatus.submitted, score=15.0)
    db_session.add(attempt)
    db_session.commit()

    resp = client.get(f"/series/{sample_series.id}/tests", cookies=_auth_cookie(aspirant_user, db_session))
    assert resp.status_code == 200
    data = resp.json()
    assert data["series"]["title"] == "Test Series 1"
    assert len(data["tests"]) == 2  # Only published tests
    
    test_1_res = next(t for t in data["tests"] if t["title"] == "Test 1")
    assert test_1_res["is_completed"] is True
    assert test_1_res["score"] == 15.0
    
    test_2_res = next(t for t in data["tests"] if t["title"] == "Test 2")
    assert test_2_res["is_completed"] is False


def test_get_series_tests_uses_first_submitted_attempt(
    client, db_session, sample_series, aspirant_user
):
    test1 = db_session.query(Test).filter_by(title="Test 1").first()
    db_session.add_all(
        [
            TestAttempt(
                user_id=aspirant_user.id,
                test_id=test1.id,
                status=TestStatus.submitted,
                score=15.0,
            ),
            TestAttempt(
                user_id=aspirant_user.id,
                test_id=test1.id,
                status=TestStatus.submitted,
                score=25.0,
            ),
        ]
    )
    db_session.commit()

    response = client.get(
        f"/series/{sample_series.id}/tests",
        cookies=_auth_cookie(aspirant_user, db_session),
    )

    assert response.status_code == 200
    test_results = [
        test for test in response.json()["tests"] if test["id"] == test1.id
    ]
    assert len(test_results) == 1
    assert test_results[0]["attempt_id"] is not None
    assert test_results[0]["score"] == 15.0


def test_get_series_tests_not_found(client, db_session, aspirant_user):
    resp = client.get("/series/999/tests", cookies=_auth_cookie(aspirant_user, db_session))
    assert resp.status_code == 404

def test_create_series_admin(client, db_session, admin_user):
    payload = {"title": "New Series", "description": "Description"}
    resp = client.post("/series", json=payload, cookies=_auth_cookie(admin_user, db_session))
    assert resp.status_code == 201
    assert resp.json()["title"] == "New Series"
    
    # Verify in DB
    series = db_session.query(TestSeries).filter_by(title="New Series").first()
    assert series is not None
    assert series.created_by == admin_user.id

def test_create_series_non_admin(client, db_session, aspirant_user):
    payload = {"title": "New Series"}
    resp = client.post("/series", json=payload, cookies=_auth_cookie(aspirant_user, db_session))
    assert resp.status_code == 403

def test_delete_series_admin(client, db_session, sample_series, admin_user):
    # Tests are initially linked
    linked_tests = db_session.query(Test).filter_by(series_id=sample_series.id).count()
    assert linked_tests == 3
    
    resp = client.delete(f"/series/{sample_series.id}", cookies=_auth_cookie(admin_user, db_session))
    assert resp.status_code == 200
    
    # Series is deleted
    assert db_session.query(TestSeries).filter_by(id=sample_series.id).first() is None
    
    # Tests are unlinked
    unlinked_tests = db_session.query(Test).filter_by(series_id=None).count()
    assert unlinked_tests == 3

def test_delete_series_not_found(client, db_session, admin_user):
    resp = client.delete("/series/999", cookies=_auth_cookie(admin_user, db_session))
    assert resp.status_code == 404
    assert resp.json()["detail"] == "Series not found"


def test_delete_series_resets_series_order(client, db_session, sample_series, admin_user):
    resp = client.delete(
        f"/series/{sample_series.id}", cookies=_auth_cookie(admin_user, db_session)
    )
    assert resp.status_code == 200
    assert resp.json() == {"message": "Deleted"}

    # series_order is NOT NULL, so unlinked tests fall back to the column default (0)
    orders = [t.series_order for t in db_session.query(Test).filter_by(series_id=None)]
    assert orders == [0, 0, 0]


def test_create_series_trims_and_hides_internal_fields(client, db_session, admin_user):
    resp = client.post(
        "/series",
        json={"title": "  Padded Title  ", "description": "   "},
        cookies=_auth_cookie(admin_user, db_session),
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["title"] == "Padded Title"
    assert body["description"] is None
    assert body["test_count"] == 0
    assert body["completed_count"] == 0
    assert "created_by" not in body


@pytest.mark.parametrize(
    "payload",
    [
        {"title": ""},
        {"title": "   "},
        {"title": "a" * 201},
        {"title": "ok", "description": "a" * 2001},
    ],
)
def test_create_series_rejects_invalid_payload(client, db_session, admin_user, payload):
    resp = client.post(
        "/series", json=payload, cookies=_auth_cookie(admin_user, db_session)
    )
    assert resp.status_code == 422
    assert db_session.query(TestSeries).count() == 0


def test_get_series_tests_orders_ties_by_id(client, db_session, admin_user, aspirant_user):
    series = TestSeries(title="Ties", created_by=admin_user.id)
    db_session.add(series)
    db_session.commit()
    db_session.add_all(
        [
            Test(
                title=f"Tie {i}",
                series_id=series.id,
                is_published=True,
                duration_minutes=60,
                total_marks=10,
                created_by=admin_user.id,
                series_order=1,
            )
            for i in range(5)
        ]
    )
    db_session.commit()

    resp = client.get(
        f"/series/{series.id}/tests", cookies=_auth_cookie(aspirant_user, db_session)
    )
    assert resp.status_code == 200
    ids = [t["id"] for t in resp.json()["tests"]]
    assert len(ids) == 5
    assert ids == sorted(ids)


def test_get_series_tests_question_counts_scoped_to_series(
    client, db_session, sample_series, admin_user, aspirant_user
):
    other = TestSeries(title="Other Series", created_by=admin_user.id)
    db_session.add(other)
    db_session.commit()
    other_test = Test(
        title="Other Test",
        series_id=other.id,
        is_published=True,
        duration_minutes=60,
        total_marks=10,
        created_by=admin_user.id,
        series_order=1,
    )
    db_session.add(other_test)
    db_session.commit()

    test1 = db_session.query(Test).filter_by(title="Test 1").first()
    db_session.add_all(
        [
            Question(test_id=test1.id, question_text="q1", correct_answer="A", options=["A", "B"]),
            Question(test_id=test1.id, question_text="q2", correct_answer="A", options=["A", "B"]),
            Question(test_id=other_test.id, question_text="q3", correct_answer="A", options=["A", "B"]),
        ]
    )
    db_session.commit()

    resp = client.get(
        f"/series/{sample_series.id}/tests",
        cookies=_auth_cookie(aspirant_user, db_session),
    )
    assert resp.status_code == 200
    counts = {t["title"]: t["question_count"] for t in resp.json()["tests"]}
    assert counts == {"Test 1": 2, "Test 2": 0}


def test_list_series_completed_count_ignores_standalone_tests(
    client, db_session, sample_series, admin_user, aspirant_user
):
    standalone = Test(
        title="Standalone",
        series_id=None,
        is_published=True,
        duration_minutes=60,
        total_marks=10,
        created_by=admin_user.id,
    )
    db_session.add(standalone)
    db_session.commit()
    db_session.add(
        TestAttempt(
            user_id=aspirant_user.id,
            test_id=standalone.id,
            status=TestStatus.submitted,
            score=5.0,
        )
    )
    db_session.commit()

    resp = client.get("/series", cookies=_auth_cookie(aspirant_user, db_session))
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["completed_count"] == 0


def test_empty_and_draft_only_series_hidden_from_public_and_aspirants_only(
    client, db_session, sample_series, admin_user, aspirant_user
):
    empty_series = TestSeries(title="Empty Draft Series", created_by=admin_user.id)
    draft_only_series = TestSeries(title="Draft Only Series", created_by=admin_user.id)
    db_session.add_all([empty_series, draft_only_series])
    db_session.commit()
    db_session.add(
        Test(
            title="Hidden Draft",
            series_id=draft_only_series.id,
            is_published=False,
            duration_minutes=30,
            total_marks=10,
            created_by=admin_user.id,
        )
    )
    db_session.commit()

    unauth_titles = [s["title"] for s in client.get("/series").json()]
    assert unauth_titles == ["Test Series 1"]

    aspirant_cookies = _auth_cookie(aspirant_user, db_session)
    aspirant_titles = [s["title"] for s in client.get("/series", cookies=aspirant_cookies).json()]
    assert aspirant_titles == ["Test Series 1"]
    assert client.get(f"/series/{empty_series.id}/tests", cookies=aspirant_cookies).status_code == 404
    assert client.get(f"/series/{draft_only_series.id}/tests", cookies=aspirant_cookies).status_code == 404

    admin_cookies = _auth_cookie(admin_user, db_session)
    admin_titles = {s["title"] for s in client.get("/series", cookies=admin_cookies).json()}
    assert admin_titles == {"Test Series 1", "Empty Draft Series", "Draft Only Series"}
    assert client.get(f"/series/{empty_series.id}/tests", cookies=admin_cookies).status_code == 200
    assert client.get(f"/series/{draft_only_series.id}/tests", cookies=admin_cookies).status_code == 200
