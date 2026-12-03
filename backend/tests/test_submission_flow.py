from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from app.api.routes.tests.attempts import SUBMISSION_GRACE_PERIOD, _upsert_answers
from app.api.routes.tests.helpers import MAX_REATTEMPTS
from app.api.routes.tests.schemas import AnswerSubmit
from app.core.database import Base, get_db
from app.main import app as fastapi_app
from app.models.models import (
    User,
    UserRole,
    Test,
    Question,
    QuestionType,
    TestStatus,
    TestAttempt,
    UserAnswer,
    PracticeAttemptCounter,
)
from app.core.security import hash_password, create_access_token
from app.core.config import settings
import secrets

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
    db_session.commit()
    token = create_access_token({"sub": str(user.id), "role": user.role.value if hasattr(user.role, 'value') else user.role, "sid": session_id, "auth": "cookie"})
    return {settings.AUTH_COOKIE_NAME: token}

@pytest.fixture
def test_data(db_session):
    user = User(email="student@test.com", full_name="Student", hashed_password=hash_password("pass123"), role=UserRole.aspirant, is_active=True)
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    
    test = Test(title="CS Test", duration_minutes=60, total_marks=5.0, is_published=True, created_by=user.id)
    db_session.add(test)
    db_session.commit()
    db_session.refresh(test)
    
    q1 = Question(test_id=test.id, question_type=QuestionType.mcq, question_text="Q1?", options=["a","b","c","d"], correct_answer="B", marks=1.0, negative_marks=0.33, order_index=0)
    q2 = Question(test_id=test.id, question_type=QuestionType.mcq, question_text="Q2?", options=["a","b","c","d"], correct_answer="A", marks=1.0, negative_marks=0.33, order_index=1)
    q3 = Question(test_id=test.id, question_type=QuestionType.msq, question_text="Q3?", options=["a","b","c","d"], correct_answer="A,C", marks=2.0, negative_marks=0.0, order_index=2)
    q4 = Question(test_id=test.id, question_type=QuestionType.nat, question_text="Q4?", options=[], correct_answer="42", marks=1.0, negative_marks=0.0, order_index=3)
    db_session.add_all([q1, q2, q3, q4])
    db_session.commit()
    for q in [q1, q2, q3, q4]: db_session.refresh(q)
    
    return {"user": user, "test": test, "questions": [q1, q2, q3, q4]}

def test_start_test(client, db_session, test_data):
    response = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    assert response.status_code == 200
    assert response.json()["status"] == "in_progress"

def test_start_test_resumes_in_progress_attempt_and_saved_answers(
    client, db_session, test_data
):
    first_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    assert first_resp.status_code == 200
    assert first_resp.json()["status"] == "in_progress"
    old_attempt_id = first_resp.json()["id"]
    started_at = first_resp.json()["started_at"]

    # Simulate an autosaved answer from before the reload.
    db_session.add(
        UserAnswer(
            attempt_id=old_attempt_id,
            question_id=test_data["questions"][0].id,
            selected_answer="B",
            time_spent_seconds=10,
        )
    )
    db_session.commit()
    # Starting again after a reload resumes the same attempt and its answers.
    second_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    assert second_resp.status_code == 200
    assert second_resp.json()["status"] == "in_progress"
    assert second_resp.json()["id"] == old_attempt_id
    assert second_resp.json()["started_at"] == started_at
    assert second_resp.json()["answers"] == [
        {
            "question_id": test_data["questions"][0].id,
            "selected_answer": "B",
            "time_spent_seconds": 10,
        }
    ]

    # The saved answer remains attached to the resumed attempt.
    assert (
        db_session.query(UserAnswer)
        .filter(UserAnswer.attempt_id == old_attempt_id)
        .count()
        == 1
    )
    # The resumed attempt remains the only active attempt for this test.
    in_progress_count = (
        db_session.query(TestAttempt)
        .filter(
            TestAttempt.user_id == test_data["user"].id,
            TestAttempt.test_id == test_data["test"].id,
            TestAttempt.status == TestStatus.in_progress,
        )
        .count()
    )
    assert in_progress_count == 1
    surviving = (
        db_session.query(TestAttempt)
        .filter(
            TestAttempt.user_id == test_data["user"].id,
            TestAttempt.test_id == test_data["test"].id,
            TestAttempt.status == TestStatus.in_progress,
        )
        .one()
    )
    assert surviving.id == second_resp.json()["id"]

def test_get_questions_returns_optimized_cloudinary_images(client, db_session, test_data):
    question = test_data["questions"][0]
    question.question_image_url = (
        "https://res.cloudinary.com/test_cloud/image/upload/v1/question.jpg"
    )
    question.option_images = {
        "A": "https://res.cloudinary.com/test_cloud/image/upload/v1/option_a.jpg",
        "B": "/uploads/option_b.jpg",
    }
    db_session.commit()

    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]

    response = client.get(
        f"/tests/{test_data['test'].id}/attempt/{attempt_id}/questions",
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 200
    first_question = response.json()[0]
    assert (
        first_question["question_image_url"]
        == "https://res.cloudinary.com/test_cloud/image/upload/f_auto,q_auto/v1/question.jpg"
    )
    assert first_question["option_images"] == {
        "A": "https://res.cloudinary.com/test_cloud/image/upload/f_auto,q_auto/v1/option_a.jpg",
        "B": "/uploads/option_b.jpg",
    }

def test_save_answers(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    q1_id = test_data['questions'][0].id
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/save", json={
        "answers": [{"question_id": q1_id, "selected_answer": "B", "time_spent_seconds": 10}]
    }, cookies=_auth_cookie(test_data['user'], db_session))
    assert response.status_code == 200


def test_duplicate_question_ids_are_reconciled_to_one_answer(
    client, db_session, test_data
):
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]
    question_id = test_data["questions"][0].id
    response = client.post(
        f"/tests/{test_data['test'].id}/attempt/{attempt_id}/save",
        json={
            "answers": [
                {"question_id": question_id, "selected_answer": "A"},
                {"question_id": question_id, "selected_answer": "B"},
            ]
        },
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 200
    answers = db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).all()
    assert len(answers) == 1
    assert answers[0].selected_answer == "B"


def test_save_answers_removes_answers_missing_from_autosave_snapshot(
    client, db_session, test_data
):
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]
    q1_id, q2_id = [q.id for q in test_data["questions"][:2]]
    save_url = f"/tests/{test_data['test'].id}/attempt/{attempt_id}/save"
    cookies = _auth_cookie(test_data["user"], db_session)

    initial_save = client.post(
        save_url,
        json={
            "answers": [
                {"question_id": q1_id, "selected_answer": "A"},
                {"question_id": q2_id, "selected_answer": "B"},
            ]
        },
        cookies=cookies,
    )
    assert initial_save.status_code == 200
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 2

    cleared_save = client.post(
        save_url,
        json={"answers": [{"question_id": q2_id, "selected_answer": "A"}]},
        cookies=cookies,
    )
    assert cleared_save.status_code == 200
    persisted = (
        db_session.query(UserAnswer)
        .filter_by(attempt_id=attempt_id)
        .all()
    )
    assert [(answer.question_id, answer.selected_answer) for answer in persisted] == [
        (q2_id, "A")
    ]

    empty_save = client.post(save_url, json={"answers": []}, cookies=cookies)
    assert empty_save.status_code == 200
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 0

def test_submit_correct_mcq_answers(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    q1_id = test_data['questions'][0].id
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={
        "answers": [{"question_id": q1_id, "selected_answer": "B", "time_spent_seconds": 10}]
    }, cookies=_auth_cookie(test_data['user'], db_session))
    
    assert response.status_code == 200
    assert response.json()["score"] == 1.0
    assert response.json()["status"] == "submitted"


def test_submit_rejects_attempt_past_time_limit(client, db_session, test_data):
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]
    attempt = db_session.query(TestAttempt).filter_by(id=attempt_id).one()
    attempt.started_at -= timedelta(hours=2)
    db_session.commit()

    response = client.post(
        f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit",
        json={"answers": []},
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Test attempt expired. Please start a new attempt."
    assert db_session.query(TestAttempt).filter_by(id=attempt_id).one_or_none() is None

    restart_response = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    assert restart_response.status_code == 200
    assert restart_response.json()["status"] == "in_progress"


def test_start_replaces_expired_in_progress_attempt(
    client, db_session, test_data
):
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    old_attempt_id = start_resp.json()["id"]
    attempt = db_session.query(TestAttempt).filter_by(id=old_attempt_id).one()
    attempt.started_at -= timedelta(hours=2)
    db_session.add(
        UserAnswer(
            attempt_id=old_attempt_id,
            question_id=test_data["questions"][0].id,
            selected_answer="B",
        )
    )
    db_session.commit()

    response = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "in_progress"
    assert response.json()["answers"] == []
    assert (
        db_session.query(UserAnswer).filter_by(attempt_id=old_attempt_id).count() == 0
    )


def test_submit_allows_small_request_transit_grace(client, db_session, test_data):
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]
    attempt = db_session.query(TestAttempt).filter_by(id=attempt_id).one()
    attempt.started_at -= timedelta(minutes=60, seconds=3)
    db_session.commit()

    response = client.post(
        f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit",
        json={"answers": []},
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "submitted"


def test_submit_allows_slow_network_auto_submit_within_grace(
    client, db_session, test_data
):
    """A client auto-submit that lands 25s after the deadline (slow network or a
    queued request) must still be graded instead of deleting the attempt."""
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]
    attempt = db_session.query(TestAttempt).filter_by(id=attempt_id).one()
    attempt.started_at -= timedelta(minutes=60, seconds=25)
    db_session.commit()

    response = client.post(
        f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit",
        json={"answers": []},
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "submitted"


def test_submit_rejects_attempt_just_past_grace_window(
    client, db_session, test_data
):
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]
    attempt = db_session.query(TestAttempt).filter_by(id=attempt_id).one()
    attempt.started_at -= (
        timedelta(minutes=60) + SUBMISSION_GRACE_PERIOD + timedelta(seconds=5)
    )
    db_session.commit()

    response = client.post(
        f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit",
        json={"answers": []},
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Test attempt expired. Please start a new attempt."
    assert db_session.query(TestAttempt).filter_by(id=attempt_id).one_or_none() is None


def test_submit_wrong_mcq_answers(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    q1_id = test_data['questions'][0].id
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={
        "answers": [{"question_id": q1_id, "selected_answer": "C", "time_spent_seconds": 10}]
    }, cookies=_auth_cookie(test_data['user'], db_session))
    
    assert response.status_code == 200


def test_negative_submission_score_is_preserved_in_result_and_leaderboard(
    client, db_session, test_data
):
    start_resp = client.post(
        f"/tests/{test_data['test'].id}/start",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    attempt_id = start_resp.json()["id"]
    q1_id, q2_id = [q.id for q in test_data["questions"][:2]]

    response = client.post(
        f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit",
        json={
            "answers": [
                {"question_id": q1_id, "selected_answer": "A"},
                {"question_id": q2_id, "selected_answer": "B"},
            ]
        },
        cookies=_auth_cookie(test_data["user"], db_session),
    )

    assert response.status_code == 200
    assert response.json()["score"] == -0.66
    result = client.get(
        f"/tests/attempt/{attempt_id}/result",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    assert result.status_code == 200
    assert result.json()["score"] == -0.66
    assert result.json()["answers"][0]["marks_awarded"] == -0.33
    assert result.json()["answers"][1]["marks_awarded"] == -0.33

    leaderboard = client.get(
        f"/tests/{test_data['test'].id}/leaderboard",
        cookies=_auth_cookie(test_data["user"], db_session),
    )
    assert leaderboard.status_code == 200
    assert leaderboard.json()["leaderboard"][0]["score"] == -0.66

def test_submit_msq_test(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    q3_id = test_data['questions'][2].id
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={
        "answers": [{"question_id": q3_id, "selected_answer": "A,C", "time_spent_seconds": 10}]
    }, cookies=_auth_cookie(test_data['user'], db_session))
    
    assert response.status_code == 200
    assert response.json()["score"] == 2.0

def test_submit_msq_partial_wrong(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    q3_id = test_data['questions'][2].id
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={
        "answers": [{"question_id": q3_id, "selected_answer": "A", "time_spent_seconds": 10}]
    }, cookies=_auth_cookie(test_data['user'], db_session))
    
    assert response.status_code == 200
    assert response.json()["score"] == 0.0

def test_submit_nat_test(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    q4_id = test_data['questions'][3].id
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={
        "answers": [{"question_id": q4_id, "selected_answer": "42.0", "time_spent_seconds": 10}]
    }, cookies=_auth_cookie(test_data['user'], db_session))
    
    assert response.status_code == 200
    assert response.json()["score"] == 1.0

def test_cannot_submit_already_submitted_test(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={"answers": []}, cookies=_auth_cookie(test_data['user'], db_session))
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={"answers": []}, cookies=_auth_cookie(test_data['user'], db_session))
    assert response.status_code == 400

def test_cannot_save_to_submitted_attempt(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={"answers": []}, cookies=_auth_cookie(test_data['user'], db_session))
    response = client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/save", json={"answers": []}, cookies=_auth_cookie(test_data['user'], db_session))
    assert response.status_code == 400

def test_test_result_retrieval(client, db_session, test_data):
    start_resp = client.post(f"/tests/{test_data['test'].id}/start", cookies=_auth_cookie(test_data['user'], db_session))
    attempt_id = start_resp.json()["id"]
    
    q1_id = test_data['questions'][0].id
    client.post(f"/tests/{test_data['test'].id}/attempt/{attempt_id}/submit", json={
        "answers": [{"question_id": q1_id, "selected_answer": "B", "time_spent_seconds": 10}]
    }, cookies=_auth_cookie(test_data['user'], db_session))
    
    response = client.get(f"/tests/attempt/{attempt_id}/result", cookies=_auth_cookie(test_data['user'], db_session))
    assert response.status_code == 200
    assert response.json()["score"] == 1.0


# ---------------------------------------------------------------------------
# Characterization tests (C1): pin current attempts.py behavior on main
# ---------------------------------------------------------------------------


def test_characterization_in_time_first_submit(client, db_session, test_data):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1, _, _, q4 = test_data["questions"]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    response = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/submit",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 15},
                {"question_id": q4.id, "selected_answer": "42", "time_spent_seconds": 20},
            ]
        },
        cookies=cookies,
    )

    assert response.status_code == 200
    body = response.json()
    assert body["persisted"] is True
    assert body["status"] == "submitted"
    assert body["score"] == 2.0
    assert body["submitted_at"] is not None

    attempt = db_session.get(TestAttempt, attempt_id)
    assert attempt is not None
    assert attempt.status == TestStatus.submitted
    assert attempt.score == 2.0
    assert attempt.submitted_at is not None
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 4


def test_characterization_in_time_practice_submit(client, db_session, test_data):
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

    practice_start = client.post(f"/tests/{test.id}/start", cookies=cookies).json()
    practice_id = practice_start["id"]
    assert practice_start["attempt_number"] == 2

    response = client.post(
        f"/tests/{test.id}/attempt/{practice_id}/submit",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 10}
            ]
        },
        cookies=cookies,
    )

    assert response.status_code == 200
    body = response.json()
    assert body["persisted"] is False
    assert body["id"] == f"practice-{practice_id}"
    assert body["result"]["score"] == 1.0
    assert body["result"]["counts_for_leaderboard"] is False
    assert db_session.get(TestAttempt, practice_id) is None
    counter = (
        db_session.query(PracticeAttemptCounter)
        .filter_by(user_id=test_data["user"].id, test_id=test.id)
        .one()
    )
    assert counter.count == 1


def test_characterization_late_first_submit_with_saved_answers(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    save_resp = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/save",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 12}
            ]
        },
        cookies=cookies,
    )
    assert save_resp.status_code == 200
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 1

    attempt = db_session.get(TestAttempt, attempt_id)
    assert attempt is not None
    attempt.started_at -= (
        timedelta(minutes=60) + SUBMISSION_GRACE_PERIOD + timedelta(seconds=5)
    )
    db_session.commit()

    response = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/submit",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 12}
            ]
        },
        cookies=cookies,
    )

    assert response.status_code == 400
    assert (
        response.json()["detail"] == "Test attempt expired. Please start a new attempt."
    )
    assert db_session.get(TestAttempt, attempt_id) is None
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 0


def test_characterization_late_first_submit_without_saved_rows(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    attempt = db_session.get(TestAttempt, attempt_id)
    assert attempt is not None
    attempt.started_at -= (
        timedelta(minutes=60) + SUBMISSION_GRACE_PERIOD + timedelta(seconds=5)
    )
    db_session.commit()

    response = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/submit",
        json={"answers": []},
        cookies=cookies,
    )

    assert response.status_code == 400
    assert (
        response.json()["detail"] == "Test attempt expired. Please start a new attempt."
    )
    assert db_session.get(TestAttempt, attempt_id) is None


def test_characterization_late_practice_submit(client, db_session, test_data):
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
    practice_attempt = db_session.get(TestAttempt, practice_id)
    assert practice_attempt is not None
    practice_attempt.started_at -= (
        timedelta(minutes=60) + SUBMISSION_GRACE_PERIOD + timedelta(seconds=5)
    )
    db_session.commit()

    response = client.post(
        f"/tests/{test.id}/attempt/{practice_id}/submit",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 10}
            ]
        },
        cookies=cookies,
    )

    assert response.status_code == 400
    assert (
        response.json()["detail"] == "Test attempt expired. Please start a new attempt."
    )
    assert db_session.get(TestAttempt, practice_id) is None
    counter = (
        db_session.query(PracticeAttemptCounter)
        .filter_by(user_id=test_data["user"].id, test_id=test.id)
        .one_or_none()
    )
    assert counter is None


def test_characterization_save_answers_on_active_attempt(client, db_session, test_data):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1, q2 = test_data["questions"][:2]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    resp1 = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/save",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 10},
                {"question_id": q2.id, "selected_answer": "A", "time_spent_seconds": 20},
            ]
        },
        cookies=cookies,
    )
    assert resp1.status_code == 200
    assert resp1.json() == {"message": "Saved"}
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 2

    resp2 = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/save",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "C", "time_spent_seconds": 30}
            ]
        },
        cookies=cookies,
    )
    assert resp2.status_code == 200
    assert resp2.json() == {"message": "Saved"}
    rows = db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).all()
    assert [(row.question_id, row.selected_answer, row.time_spent_seconds) for row in rows] == [
        (q1.id, "C", 30)
    ]


def test_characterization_get_questions_after_expiry_returns_200(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    attempt = db_session.get(TestAttempt, attempt_id)
    assert attempt is not None
    attempt.started_at -= timedelta(hours=2)
    db_session.commit()

    response = client.get(
        f"/tests/{test.id}/attempt/{attempt_id}/questions",
        cookies=cookies,
    )

    assert response.status_code == 200
    assert len(response.json()) == len(test_data["questions"])


def test_characterization_resubmit_already_submitted_returns_400(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    first_submit = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/submit",
        json={
            "answers": [
                {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 10}
            ]
        },
        cookies=cookies,
    )
    assert first_submit.status_code == 200
    assert first_submit.json()["score"] == 1.0

    second_submit = client.post(
        f"/tests/{test.id}/attempt/{attempt_id}/submit",
        json={"answers": []},
        cookies=cookies,
    )
    assert second_submit.status_code == 400
    assert second_submit.json()["detail"] == "Already submitted"

    attempt = db_session.get(TestAttempt, attempt_id)
    assert attempt is not None
    assert attempt.status == TestStatus.submitted
    assert attempt.score == 1.0
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 4


def test_upsert_answers_keeps_session_in_sync_when_answers_preloaded(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1, q2 = test_data["questions"][:2]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    attempt = db_session.get(TestAttempt, attempt_id)
    assert attempt is not None

    db_session.add(
        UserAnswer(
            attempt_id=attempt_id,
            question_id=q1.id,
            selected_answer="A",
            time_spent_seconds=5,
        )
    )
    db_session.commit()

    # Pre-load attempt.answers into the session, then replace q1 with q2 and re-add q1.
    assert len(attempt.answers) == 1
    new_rows = _upsert_answers(
        db_session,
        attempt,
        [AnswerSubmit(question_id=q2.id, selected_answer="B", time_spent_seconds=9)],
    )
    db_session.add_all(new_rows)
    db_session.commit()

    reloaded_rows = _upsert_answers(
        db_session,
        attempt,
        [AnswerSubmit(question_id=q1.id, selected_answer="C", time_spent_seconds=15)],
    )
    db_session.add_all(reloaded_rows)
    db_session.commit()

    persisted = db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).all()
    assert [
        (row.question_id, row.selected_answer, row.time_spent_seconds)
        for row in persisted
    ] == [(q1.id, "C", 15)]


def test_save_and_submit_lock_test_attempt_without_joins_on_postgres(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]
    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]

    compiled_queries: list[str] = []

    @event.listens_for(db_session, "do_orm_execute")
    def _capture_sql(orm_execute_state):
        if orm_execute_state.is_select:
            compiled = str(
                orm_execute_state.statement.compile(dialect=postgresql.dialect())
            )
            compiled_queries.append(compiled)

    try:
        save_resp = client.post(
            f"/tests/{test.id}/attempt/{attempt_id}/save",
            json={
                "answers": [
                    {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 5}
                ]
            },
            cookies=cookies,
        )
        assert save_resp.status_code == 200
        save_locks = [sql for sql in compiled_queries if "FOR UPDATE" in sql]
        assert len(save_locks) == 1
        assert "FOR UPDATE OF test_attempts" in save_locks[0]
        assert "JOIN" not in save_locks[0].upper()

        compiled_queries.clear()
        submit_resp = client.post(
            f"/tests/{test.id}/attempt/{attempt_id}/submit",
            json={
                "answers": [
                    {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 5}
                ]
            },
            cookies=cookies,
        )
        assert submit_resp.status_code == 200
        submit_locks = [sql for sql in compiled_queries if "FOR UPDATE" in sql]
        assert len(submit_locks) == 1
        assert "FOR UPDATE OF test_attempts" in submit_locks[0]
        assert "JOIN" not in submit_locks[0].upper()
    finally:
        event.remove(db_session, "do_orm_execute", _capture_sql)


def test_submit_enforces_reattempt_limit_before_deleting_user_answers(
    client, db_session, test_data
):
    cookies = _auth_cookie(test_data["user"], db_session)
    test = test_data["test"]
    q1 = test_data["questions"][0]

    attempt_id = client.post(f"/tests/{test.id}/start", cookies=cookies).json()["id"]
    assert (
        client.post(
            f"/tests/{test.id}/attempt/{attempt_id}/save",
            json={
                "answers": [
                    {"question_id": q1.id, "selected_answer": "B", "time_spent_seconds": 5}
                ]
            },
            cookies=cookies,
        ).status_code
        == 200
    )

    # Simulate exhausted practice counter before submit executes.
    db_session.add(
        PracticeAttemptCounter(
            user_id=test_data["user"].id,
            test_id=test.id,
            count=MAX_REATTEMPTS + 1,
        )
    )
    db_session.commit()

    sql_statements: list[str] = []
    engine = db_session.get_bind()

    def _capture_cursor(conn, cursor, statement, parameters, context, executemany):
        sql_statements.append(statement)

    event.listen(engine, "before_cursor_execute", _capture_cursor)
    try:
        response = client.post(
            f"/tests/{test.id}/attempt/{attempt_id}/submit",
            json={"answers": []},
            cookies=cookies,
        )
    finally:
        event.remove(engine, "before_cursor_execute", _capture_cursor)

    assert response.status_code == 400
    assert (
        response.json()["detail"]
        == f"Maximum attempts ({MAX_REATTEMPTS + 1}) reached for this test."
    )
    assert not any("DELETE FROM user_answers" in stmt for stmt in sql_statements)
    assert db_session.query(UserAnswer).filter_by(attempt_id=attempt_id).count() == 1
