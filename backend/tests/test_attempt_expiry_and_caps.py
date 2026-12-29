from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import require_aspirant
from app.api.routes.tests import router as _tests_router
from app.api.routes.tests.attempts import SUBMISSION_GRACE_PERIOD
from app.api.routes.tests.schemas import (
    MAX_BULK_ANSWERS,
    MAX_SELECTED_ANSWER_LENGTH,
    MAX_TIME_SPENT_SECONDS,
)
from app.core.database import Base, get_db
from app.models.models import (
    Question,
    QuestionType,
    Test,
    TestAttempt,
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
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    db = session_factory()
    user = User(email="student@example.com", full_name="Student", role=UserRole.aspirant)
    test = Test(
        title="Timed Test",
        duration_minutes=30,
        total_marks=2.0,
        is_published=True,
    )
    db.add_all([user, test])
    db.commit()
    db.refresh(user)
    db.refresh(test)
    q1 = Question(
        test_id=test.id,
        question_type=QuestionType.mcq,
        question_text="Q1",
        options=["A", "B", "C", "D"],
        correct_answer="A",
        marks=1.0,
        negative_marks=0.33,
        order_index=0,
    )
    q2 = Question(
        test_id=test.id,
        question_type=QuestionType.mcq,
        question_text="Q2",
        options=["A", "B", "C", "D"],
        correct_answer="B",
        marks=1.0,
        negative_marks=0.33,
        order_index=1,
    )
    db.add_all([q1, q2])
    db.commit()
    db.refresh(q1)
    db.refresh(q2)
    ids = {
        "user_id": user.id,
        "test_id": test.id,
        "q_ids": [q1.id, q2.id],
    }
    db.close()

    app = FastAPI()
    app.include_router(_tests_router)

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    class _CurrentUser:
        id = ids["user_id"]
        email = "student@example.com"
        full_name = "Student"
        role = UserRole.aspirant

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_aspirant] = lambda: _CurrentUser()
    try:
        yield TestClient(app), session_factory, ids
    finally:
        engine.dispose()


def _create_attempt(session_factory, ids, started_at, status=TestStatus.in_progress):
    db = session_factory()
    try:
        attempt = TestAttempt(
            user_id=ids["user_id"],
            test_id=ids["test_id"],
            status=status,
            started_at=started_at,
        )
        db.add(attempt)
        db.commit()
        db.refresh(attempt)
        return attempt.id
    finally:
        db.close()


def test_get_questions_allows_valid_and_rejects_expired_attempt(ctx):
    client, session_factory, ids = ctx
    now = datetime.now(timezone.utc)
    active_id = _create_attempt(session_factory, ids, started_at=now)
    expired_start = now - timedelta(minutes=30) - SUBMISSION_GRACE_PERIOD - timedelta(seconds=5)
    expired_id = _create_attempt(session_factory, ids, started_at=expired_start)

    valid_resp = client.get(f"/tests/{ids['test_id']}/attempt/{active_id}/questions")
    assert valid_resp.status_code == 200
    assert len(valid_resp.json()) == 2
    assert "correct_answer" not in valid_resp.text

    expired_resp = client.get(f"/tests/{ids['test_id']}/attempt/{expired_id}/questions")
    assert expired_resp.status_code == 400
    assert expired_resp.json()["detail"] == "Test attempt expired. Please start a new attempt."


def test_get_questions_allows_in_progress_attempt_after_unpublish(ctx):
    client, session_factory, ids = ctx
    attempt_id = _create_attempt(
        session_factory, ids, started_at=datetime.now(timezone.utc)
    )
    db = session_factory()
    try:
        test = db.get(Test, ids["test_id"])
        test.is_published = False
        db.commit()
    finally:
        db.close()

    resp = client.get(f"/tests/{ids['test_id']}/attempt/{attempt_id}/questions")
    assert resp.status_code == 200
    assert len(resp.json()) == 2


def test_save_and_submit_enforce_answer_payload_bounds(ctx):
    client, session_factory, ids = ctx
    attempt_id = _create_attempt(
        session_factory, ids, started_at=datetime.now(timezone.utc)
    )
    save_url = f"/tests/{ids['test_id']}/attempt/{attempt_id}/save"
    submit_url = f"/tests/{ids['test_id']}/attempt/{attempt_id}/submit"

    # Exceeds test question count (2)
    extra_answers = [
        {"question_id": ids["q_ids"][0], "selected_answer": "A", "time_spent_seconds": 1},
        {"question_id": ids["q_ids"][1], "selected_answer": "B", "time_spent_seconds": 1},
        {"question_id": ids["q_ids"][0], "selected_answer": "C", "time_spent_seconds": 1},
    ]
    assert client.post(save_url, json={"answers": extra_answers}).status_code == 422
    assert client.post(submit_url, json={"answers": extra_answers}).status_code == 422

    # Hard upper bound on bulk list length
    huge_list = [
        {"question_id": ids["q_ids"][0], "selected_answer": "A", "time_spent_seconds": 0}
        for _ in range(MAX_BULK_ANSWERS + 1)
    ]
    assert client.post(save_url, json={"answers": huge_list}).status_code == 422

    # Selected answer string length cap
    too_long_answer = [
        {
            "question_id": ids["q_ids"][0],
            "selected_answer": "A" * (MAX_SELECTED_ANSWER_LENGTH + 1),
            "time_spent_seconds": 0,
        }
    ]
    assert client.post(save_url, json={"answers": too_long_answer}).status_code == 422

    # Exact max length accepted
    exact_len_answer = [
        {
            "question_id": ids["q_ids"][0],
            "selected_answer": "A" * MAX_SELECTED_ANSWER_LENGTH,
            "time_spent_seconds": MAX_TIME_SPENT_SECONDS,
        }
    ]
    assert client.post(save_url, json={"answers": exact_len_answer}).status_code == 200

    # Time spent upper bound
    too_much_time = [
        {
            "question_id": ids["q_ids"][0],
            "selected_answer": "A",
            "time_spent_seconds": MAX_TIME_SPENT_SECONDS + 1,
        }
    ]
    assert client.post(save_url, json={"answers": too_much_time}).status_code == 422
