"""Tests for start_test handling of expired and active attempts.

Note:
- Expired first attempt with saved non-blank answers on main is currently pinned by
  test_submission_flow.py::test_start_replaces_expired_in_progress_attempt (updated in C3).
- Expired first attempt with no UserAnswer rows is covered by
  test_attempt_lifecycle_responses.py::test_start_test_authorization_resumption_and_attempt_cap.
"""
import secrets
from datetime import timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.routes.tests.attempts import SUBMISSION_GRACE_PERIOD, _attempt_deadline
from app.core.config import settings
from app.core.database import Base, get_db
from app.core.security import create_access_token, hash_password
from app.main import app as fastapi_app
from app.models.models import (
    PracticeAttemptCounter,
    Question,
    QuestionType,
    Test,
    TestAttempt,
    TestStatus,
    User,
    UserAnswer,
    UserRole,
)


@pytest.fixture
def db_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


@pytest.fixture
def client(db_session):
    def override():
        yield db_session

    fastapi_app.dependency_overrides[get_db] = override
    with TestClient(fastapi_app, base_url="https://testserver") as c:
        yield c
    fastapi_app.dependency_overrides.clear()


def _auth_cookie(user: User, db_session) -> dict[str, str]:
    session_id = secrets.token_hex(32)
    user.current_session_id = session_id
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


@pytest.fixture
def test_data(db_session):
    user = User(
        email="start-expiry@test.com",
        full_name="Start Expiry Student",
        hashed_password=hash_password("pass123"),
        role=UserRole.aspirant,
        is_active=True,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)

    test = Test(
        title="Expiry CS Test",
        duration_minutes=60,
        total_marks=5.0,
        is_published=True,
        created_by=user.id,
    )
    db_session.add(test)
    db_session.commit()
    db_session.refresh(test)

    q1 = Question(
        test_id=test.id,
        question_type=QuestionType.mcq,
        question_text="Q1?",
        options=["a", "b", "c", "d"],
        correct_answer="B",
        marks=1.0,
        negative_marks=0.33,
        order_index=0,
    )
    q2 = Question(
        test_id=test.id,
        question_type=QuestionType.mcq,
        question_text="Q2?",
        options=["a", "b", "c", "d"],
        correct_answer="A",
        marks=1.0,
        negative_marks=0.33,
        order_index=1,
    )
    q3 = Question(
        test_id=test.id,
        question_type=QuestionType.msq,
        question_text="Q3?",
        options=["a", "b", "c", "d"],
        correct_answer="A,C",
        marks=2.0,
        negative_marks=0.0,
        order_index=2,
    )
    q4 = Question(
        test_id=test.id,
        question_type=QuestionType.nat,
        question_text="Q4?",
        options=[],
        correct_answer="42",
        marks=1.0,
        negative_marks=0.0,
        order_index=3,
    )
    db_session.add_all([q1, q2, q3, q4])
    db_session.commit()
    for q in (q1, q2, q3, q4):
        db_session.refresh(q)

    return {"user": user, "test": test, "questions": [q1, q2, q3, q4]}


@pytest.mark.parametrize(
    "saved_rows",
    [
        [{"selected_answer": None, "time_spent_seconds": 30}],
        [{"selected_answer": "   ", "time_spent_seconds": 15}],
        [
            {"selected_answer": None, "time_spent_seconds": 10},
            {"selected_answer": "", "time_spent_seconds": 20},
        ],
    ],
)
def test_start_deletes_expired_attempt_with_blank_only_saved_rows(
    client, db_session, test_data, saved_rows
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    questions = test_data["questions"]

    first_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    assert (
        client.post(
            f"/tests/{test.id}/attempt/{first_id}/save",
            json={
                "answers": [
                    {"question_id": q.id, **row} for q, row in zip(questions, saved_rows)
                ]
            },
            cookies=cookies,
        ).status_code
        == 200
    )

    attempt = db_session.get(TestAttempt, first_id)
    assert attempt is not None
    attempt.started_at -= (
        timedelta(minutes=test.duration_minutes)
        + SUBMISSION_GRACE_PERIOD
        + timedelta(seconds=5)
    )
    db_session.commit()
    expired_started_at = attempt.started_at.isoformat()

    resp = client.post(f"/tests/{test.id}/start", cookies=cookies)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "in_progress"
    assert body["started_at"] != expired_started_at
    assert body["answers"] == []
    assert body["attempt_number"] == 1
    assert (
        db_session.query(TestAttempt)
        .filter_by(user_id=test_data["user"].id, test_id=test.id, status=TestStatus.submitted)
        .count()
        == 0
    )
    assert db_session.query(UserAnswer).count() == 0


def test_start_deletes_expired_practice_attempt_without_bumping_counter(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]

    first_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    assert (
        client.post(
            f"/tests/{test.id}/attempt/{first_id}/submit",
            json={"answers": []},
            cookies=cookies,
        ).status_code
        == 200
    )

    practice_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    # Even if UserAnswer rows exist on a practice attempt, an expired practice
    # attempt must be deleted rather than graded or counted.
    db_session.add(
        UserAnswer(
            attempt_id=practice_id,
            question_id=q1.id,
            selected_answer="B",
            time_spent_seconds=12,
        )
    )
    practice_attempt = db_session.get(TestAttempt, practice_id)
    assert practice_attempt is not None
    practice_attempt.started_at -= (
        timedelta(minutes=test.duration_minutes)
        + SUBMISSION_GRACE_PERIOD
        + timedelta(seconds=5)
    )
    db_session.commit()
    expired_started_at = practice_attempt.started_at.isoformat()

    resp = client.post(f"/tests/{test.id}/start", cookies=cookies)
    assert resp.status_code == 200
    body = resp.json()
    assert body["started_at"] != expired_started_at
    assert body["status"] == "in_progress"
    assert body["answers"] == []
    assert body["attempt_number"] == 2
    db_session.expire_all()
    assert db_session.query(UserAnswer).filter_by(attempt_id=body["id"]).count() == 0
    assert (
        db_session.query(PracticeAttemptCounter)
        .filter_by(user_id=test_data["user"].id, test_id=test.id)
        .one_or_none()
        is None
    )
    assert (
        db_session.query(TestAttempt)
        .filter_by(user_id=test_data["user"].id, test_id=test.id, status=TestStatus.submitted)
        .count()
        == 1
    )


def test_start_resumes_non_expired_attempt_within_grace_period(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]

    first = client.post(f"/tests/{test.id}/start", cookies=cookies).json()
    attempt_id = first["id"]
    assert (
        client.post(
            f"/tests/{test.id}/attempt/{attempt_id}/save",
            json={
                "answers": [
                    {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 18}
                ]
            },
            cookies=cookies,
        ).status_code
        == 200
    )

    # 10s past nominal duration is still inside SUBMISSION_GRACE_PERIOD (30s).
    attempt = db_session.get(TestAttempt, attempt_id)
    assert attempt is not None
    attempt.started_at -= timedelta(minutes=test.duration_minutes, seconds=10)
    db_session.commit()

    resumed = client.post(f"/tests/{test.id}/start", cookies=cookies)
    assert resumed.status_code == 200
    body = resumed.json()
    assert body["id"] == attempt_id
    assert body["status"] == "in_progress"
    assert body["attempt_number"] == 1
    assert body["answers"] == [
        {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 18}
    ]


@pytest.mark.xfail(
    strict=True,
    reason="C3 will grade and persist expired first attempts with saved non-blank answers during start_test",
)
def test_start_finalizes_expired_first_attempt_with_saved_answers(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1, q2, _, _ = test_data["questions"]

    attempt_1_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    assert (
        client.post(
            f"/tests/{test.id}/attempt/{attempt_1_id}/save",
            json={
                "answers": [
                    {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 12},
                    {"question_id": q2.id, "selected_answer": None, "time_spent_seconds": 25},
                ]
            },
            cookies=cookies,
        ).status_code
        == 200
    )

    attempt = db_session.get(TestAttempt, attempt_1_id)
    assert attempt is not None
    attempt.started_at -= (
        timedelta(minutes=test.duration_minutes)
        + SUBMISSION_GRACE_PERIOD
        + timedelta(seconds=5)
    )
    db_session.commit()
    expected_deadline = _attempt_deadline(attempt, test)

    resp = client.post(f"/tests/{test.id}/start", cookies=cookies)
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] != attempt_1_id
    assert body["status"] == "in_progress"
    assert body["answers"] == []

    db_session.expire_all()
    persisted = db_session.get(TestAttempt, attempt_1_id)
    assert persisted is not None
    assert persisted.status == TestStatus.submitted
    assert persisted.submitted_at is not None
    assert persisted.submitted_at.replace(tzinfo=timezone.utc) == expected_deadline
    assert persisted.score == 1.0
    assert persisted.total_marks == 5.0

    rows = db_session.query(UserAnswer).filter_by(attempt_id=attempt_1_id).all()
    assert len(rows) == 4
    by_qid = {row.question_id: row for row in rows}
    assert by_qid[q1.id].selected_answer == "B"
    assert by_qid[q1.id].is_correct is True
    assert by_qid[q1.id].marks_awarded == 1.0
    assert by_qid[q1.id].time_spent_seconds == 12
    assert by_qid[q2.id].selected_answer is None
    assert by_qid[q2.id].time_spent_seconds == 25

    lb = client.get(f"/tests/{test.id}/leaderboard", cookies=cookies)
    assert lb.status_code == 200
    entries = lb.json()["leaderboard"]
    assert len(entries) == 1
    assert entries[0]["user_id"] == test_data["user"].id
    assert entries[0]["score"] == 1.0


@pytest.mark.xfail(
    strict=True,
    reason="C3 will return a practice attempt (attempt_number=2) after finalizing an expired first attempt",
)
def test_start_new_attempt_after_finalize_is_practice_with_attempt_number_2(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]

    attempt_1_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    assert (
        client.post(
            f"/tests/{test.id}/attempt/{attempt_1_id}/save",
            json={
                "answers": [
                    {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 10}
                ]
            },
            cookies=cookies,
        ).status_code
        == 200
    )

    attempt = db_session.get(TestAttempt, attempt_1_id)
    assert attempt is not None
    attempt.started_at -= (
        timedelta(minutes=test.duration_minutes)
        + SUBMISSION_GRACE_PERIOD
        + timedelta(seconds=5)
    )
    db_session.commit()

    resp = client.post(f"/tests/{test.id}/start", cookies=cookies)
    assert resp.status_code == 200
    start_body = resp.json()
    new_id = start_body["id"]
    assert new_id != attempt_1_id
    assert start_body["status"] == "in_progress"
    assert start_body["answers"] == []
    assert start_body["attempt_number"] == 2
    assert start_body["max_attempts"] == 6

    submit_resp = client.post(
        f"/tests/{test.id}/attempt/{new_id}/submit",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "C", "time_spent_seconds": 5}
            ]
        },
        cookies=cookies,
    )
    assert submit_resp.status_code == 200
    submit_body = submit_resp.json()
    assert submit_body["persisted"] is False
    assert submit_body["id"] == f"practice-{new_id}"
    assert submit_body["result"]["counts_for_leaderboard"] is False
    assert submit_body["result"]["attempt_number"] == 2

    counter = (
        db_session.query(PracticeAttemptCounter)
        .filter_by(user_id=test_data["user"].id, test_id=test.id)
        .one()
    )
    assert counter.count == 1


@pytest.mark.xfail(
    strict=True,
    reason="C3 sequential start_test after finalize resumes the new attempt instead of creating a third",
)
def test_start_twice_after_finalize_resumes_same_practice_attempt(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]

    attempt_1_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    assert (
        client.post(
            f"/tests/{test.id}/attempt/{attempt_1_id}/save",
            json={
                "answers": [
                    {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 10}
                ]
            },
            cookies=cookies,
        ).status_code
        == 200
    )

    attempt = db_session.get(TestAttempt, attempt_1_id)
    assert attempt is not None
    attempt.started_at -= (
        timedelta(minutes=test.duration_minutes)
        + SUBMISSION_GRACE_PERIOD
        + timedelta(seconds=5)
    )
    db_session.commit()

    first_resp = client.post(f"/tests/{test.id}/start", cookies=cookies)
    second_resp = client.post(f"/tests/{test.id}/start", cookies=cookies)
    assert first_resp.status_code == 200
    assert second_resp.status_code == 200

    first_body = first_resp.json()
    second_body = second_resp.json()
    assert first_body["id"] != attempt_1_id
    assert second_body["id"] == first_body["id"]
    assert first_body["attempt_number"] == 2
    assert second_body["attempt_number"] == 2

    db_session.expire_all()
    attempts = (
        db_session.query(TestAttempt)
        .filter_by(user_id=test_data["user"].id, test_id=test.id)
        .order_by(TestAttempt.id.asc())
        .all()
    )
    assert len(attempts) == 2
    assert attempts[0].id == attempt_1_id
    assert attempts[0].status == TestStatus.submitted
    assert attempts[1].id == first_body["id"]
    assert attempts[1].status == TestStatus.in_progress
