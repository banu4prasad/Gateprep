from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import require_admin
from app.api.routes.admin import router
from app.api.routes.admin import tests as admin_tests
from app.core.database import Base, get_db
from app.models.models import (
    Question,
    QuestionType,
    Test,
    TestAttempt,
    TestSeries,
    TestStatus,
    User,
    UserRole,
)


@pytest.fixture
def ctx():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    db = session_factory()
    try:
        admin = User(email="admin@example.com", full_name="Admin", role=UserRole.admin)
        series = TestSeries(title="Series")
        db.add_all([admin, series])
        db.commit()
        db.refresh(series)
        test = Test(
            title="Mock 1",
            description="Original description",
            duration_minutes=180,
            series_id=series.id,
            series_order=3,
            category="test_series",
            series_name="made_easy",
            test_type="full",
            subject="CS",
            created_by=admin.id,
        )
        db.add(test)
        db.commit()
        db.refresh(test)
        ids = {"test_id": test.id, "series_id": series.id}
        admin_id = admin.id
    finally:
        db.close()

    app = FastAPI()
    app.include_router(router)

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    # The fixture session is closed, so hand the routes a plain object, not a detached User.
    app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id=admin_id)
    try:
        yield TestClient(app), session_factory, ids
    finally:
        engine.dispose()


def _stored(session_factory, test_id):
    db = session_factory()
    try:
        test = db.get(Test, test_id)
        db.expunge(test)
        return test
    finally:
        db.close()


def _add_question(session_factory, test_id, **kwargs):
    db = session_factory()
    try:
        data = {
            "test_id": test_id,
            "question_type": QuestionType.mcq,
            "question_text": "Q",
            "options": ["A", "B", "C", "D"],
            "correct_answer": "A",
        }
        data.update(kwargs)
        db.add(Question(**data))
        db.commit()
    finally:
        db.close()


def test_read_routes_include_series_order(ctx):
    client, _, ids = ctx

    detail = client.get(f"/admin/tests/{ids['test_id']}")
    listing = client.get("/admin/tests")

    assert detail.status_code == 200
    assert detail.json()["series_order"] == 3
    assert listing.json()[0]["series_order"] == 3


def test_patch_explicit_null_clears_nullable_fields(ctx):
    client, session_factory, ids = ctx

    response = client.patch(
        f"/admin/tests/{ids['test_id']}",
        json={"description": None, "series_id": None, "subject": None},
    )

    assert response.status_code == 200
    stored = _stored(session_factory, ids["test_id"])
    assert stored.description is None
    assert stored.series_id is None
    assert stored.subject is None


def test_patch_leaves_omitted_fields_untouched(ctx):
    client, session_factory, ids = ctx

    response = client.patch(f"/admin/tests/{ids['test_id']}", json={"title": "Renamed"})

    assert response.status_code == 200
    stored = _stored(session_factory, ids["test_id"])
    assert stored.title == "Renamed"
    assert stored.description == "Original description"
    assert stored.series_id == ids["series_id"]
    assert stored.series_order == 3
    assert stored.subject == "CS"


@pytest.mark.parametrize(
    "field", ["title", "duration_minutes", "is_published", "series_order"]
)
def test_patch_rejects_null_for_required_fields(ctx, field):
    client, session_factory, ids = ctx

    response = client.patch(f"/admin/tests/{ids['test_id']}", json={field: None})

    assert response.status_code == 422
    stored = _stored(session_factory, ids["test_id"])
    assert stored.title == "Mock 1"
    assert stored.duration_minutes == 180
    assert stored.series_order == 3


def test_patch_unknown_series_returns_404_without_mutating(ctx):
    client, session_factory, ids = ctx

    response = client.patch(
        f"/admin/tests/{ids['test_id']}",
        json={"title": "Should not stick", "series_id": 9999},
    )

    assert response.status_code == 404
    assert _stored(session_factory, ids["test_id"]).title == "Mock 1"


def test_create_unknown_series_returns_404(ctx):
    client, _, _ = ctx

    response = client.post("/admin/tests", json={"title": "New", "series_id": 9999})

    assert response.status_code == 404


def test_create_returns_declared_shape(ctx):
    client, _, ids = ctx

    response = client.post(
        "/admin/tests", json={"title": "New", "series_id": ids["series_id"]}
    )

    assert response.status_code == 201
    body = response.json()
    assert set(body) == {"id", "title", "question_count", "total_marks"}
    assert body["question_count"] == 0


def test_publish_requires_a_question_then_succeeds(ctx):
    client, session_factory, ids = ctx
    url = f"/admin/tests/{ids['test_id']}"

    blocked = client.patch(url, json={"is_published": True})
    assert blocked.status_code == 400

    _add_question(session_factory, ids["test_id"])
    published = client.patch(url, json={"is_published": True})

    assert published.status_code == 200
    assert published.json() == {"message": "Updated", "is_published": True}


def test_delete_test_survives_cloudinary_failures_and_attempts_every_asset(
    ctx, monkeypatch
):
    client, session_factory, ids = ctx
    _add_question(
        session_factory,
        ids["test_id"],
        question_image_id="folder/first",
        option_images={
            "A": "https://res.cloudinary.com/demo/image/upload/v1/folder/second.png"
        },
    )
    _add_question(session_factory, ids["test_id"], question_image_id="folder/third")

    attempted: list[str] = []

    def flaky_delete(public_id):
        attempted.append(public_id)
        raise RuntimeError("cloudinary down")

    monkeypatch.setattr(admin_tests, "delete_image", flaky_delete)

    response = client.delete(f"/admin/tests/{ids['test_id']}")

    assert response.status_code == 200
    assert response.json() == {"message": "Deleted"}
    assert sorted(attempted) == ["folder/first", "folder/second", "folder/third"]
    db = session_factory()
    try:
        assert db.get(Test, ids["test_id"]) is None
    finally:
        db.close()


def _add_attempt(session_factory, test_id, status=TestStatus.in_progress):
    db = session_factory()
    try:
        student = User(
            email="student@example.com", full_name="Student", role=UserRole.aspirant
        )
        db.add(student)
        db.commit()
        db.refresh(student)
        attempt = TestAttempt(user_id=student.id, test_id=test_id, status=status)
        db.add(attempt)
        db.commit()
    finally:
        db.close()


def test_patch_allows_duration_change_before_any_attempt(ctx):
    client, session_factory, ids = ctx

    response = client.patch(
        f"/admin/tests/{ids['test_id']}", json={"duration_minutes": 90}
    )

    assert response.status_code == 200
    assert _stored(session_factory, ids["test_id"]).duration_minutes == 90


def test_patch_blocks_duration_change_after_attempt_but_allows_metadata(ctx):
    client, session_factory, ids = ctx
    _add_attempt(session_factory, ids["test_id"])

    blocked = client.patch(
        f"/admin/tests/{ids['test_id']}", json={"duration_minutes": 90}
    )
    assert blocked.status_code == 409
    assert _stored(session_factory, ids["test_id"]).duration_minutes == 180

    # UI always sends duration_minutes even when unchanged — must stay allowed.
    allowed = client.patch(
        f"/admin/tests/{ids['test_id']}",
        json={
            "title": "Updated title",
            "description": "Updated description",
            "duration_minutes": 180,
        },
    )
    assert allowed.status_code == 200
    stored = _stored(session_factory, ids["test_id"])
    assert stored.title == "Updated title"
    assert stored.description == "Updated description"
    assert stored.duration_minutes == 180


def test_delete_test_returns_409_when_test_has_attempts(ctx):
    client, session_factory, ids = ctx
    _add_attempt(session_factory, ids["test_id"], status=TestStatus.submitted)

    response = client.delete(f"/admin/tests/{ids['test_id']}")

    assert response.status_code == 409
    assert _stored(session_factory, ids["test_id"]) is not None
