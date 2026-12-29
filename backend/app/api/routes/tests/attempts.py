from datetime import datetime, timedelta, timezone
from typing import Any, List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import case, func
from sqlalchemy.orm import Session

from app.api.deps import require_aspirant
from app.core.database import get_db
from app.models.models import Question, Test, TestAttempt, TestStatus, User, UserAnswer
from app.services.cloudinary_service import (
    optimize_delivery_image_url,
    optimize_delivery_image_urls,
)
from app.api.routes.tests.helpers import (
    MAX_REATTEMPTS,
    _attempt_out,
    _attempt_progress,
    _has_previous_submission,
    _set_practice_count,
    _submitted_attempts_query,
)
from app.api.routes.tests.schemas import (
    AnswerSubmit,
    AttemptStartResponse,
    BulkAnswerSubmit,
    MessageResponse,
    SubmitResponse,
    TestQuestionResponse,
    ViolationUpdate,
)
from app.api.routes.tests.result_builder import _evaluate_submission, _result_payload

router = APIRouter()

# The client timer does not include this window; it only absorbs network
# latency and request queueing for the final auto-submit. A submit that arrives
# after it deletes the attempt (and its autosaved answers), so keep it generous.
SUBMISSION_GRACE_PERIOD = timedelta(seconds=30)


# ---------------------------------------------------------------------------
# Shared helpers — extracted to reduce cyclomatic complexity in route handlers
# ---------------------------------------------------------------------------


def _get_user_attempt(
    db: Session,
    user_id: int,
    test_id: int,
    attempt_id: int,
    *,
    for_update: bool = False,
) -> TestAttempt:
    """Fetch a user's attempt, raising 404 if it doesn't exist."""
    query = db.query(TestAttempt).filter(
        TestAttempt.id == attempt_id,
        TestAttempt.user_id == user_id,
        TestAttempt.test_id == test_id,
    )
    if for_update:
        query = query.with_for_update(of=TestAttempt)
    attempt = query.first()
    if not attempt:
        raise HTTPException(status_code=404, detail="Attempt not found")
    return attempt


def _require_active_attempt(
    db: Session,
    user_id: int,
    test_id: int,
    attempt_id: int,
    *,
    for_update: bool = False,
    submitted_detail: str = "Invalid attempt",
) -> TestAttempt:
    """Fetch attempt; raise 404 if missing, 400 if already submitted."""
    attempt = _get_user_attempt(
        db, user_id, test_id, attempt_id, for_update=for_update
    )
    if attempt.status == TestStatus.submitted:
        raise HTTPException(status_code=400, detail=submitted_detail)
    return attempt


def _attempt_deadline(attempt: TestAttempt, test: Test) -> datetime:
    started_at = attempt.started_at
    if started_at is None:
        raise HTTPException(status_code=400, detail="Attempt start time is unavailable")
    if started_at.tzinfo is None:
        # SQLite may return timezone-aware columns as naive datetimes.
        started_at = started_at.replace(tzinfo=timezone.utc)
    else:
        started_at = started_at.astimezone(timezone.utc)
    return (
        started_at
        + timedelta(minutes=test.duration_minutes)
        + SUBMISSION_GRACE_PERIOD
    )


def _is_attempt_expired(
    attempt: TestAttempt, test: Test, now: datetime | None = None
) -> bool:
    return (now or datetime.now(timezone.utc)) > _attempt_deadline(attempt, test)


def _load_gradeable_saved_answers(
    db: Session,
    attempt_id: int,
) -> list[AnswerSubmit] | None:
    """Return mapped AnswerSubmit items when saved rows include a non-blank answer."""
    saved_rows = (
        db.query(UserAnswer)
        .filter(UserAnswer.attempt_id == attempt_id)
        .all()
    )
    has_non_blank = any(
        row.selected_answer is not None and row.selected_answer.strip() != ""
        for row in saved_rows
    )
    if not has_non_blank:
        return None

    mapped_answers = [
        AnswerSubmit(
            question_id=row.question_id,
            selected_answer=row.selected_answer,
            time_spent_seconds=max(row.time_spent_seconds or 0, 0),
        )
        for row in saved_rows
    ]
    for row in saved_rows:
        db.expunge(row)
    return mapped_answers


def _resolve_expired_submission(
    db: Session,
    attempt: TestAttempt,
    test: Test,
    is_first: bool,
) -> tuple[list[AnswerSubmit], datetime]:
    """Grade saved non-blank answers for a late first submit, else delete and 400."""
    mapped_answers = (
        _load_gradeable_saved_answers(db, attempt.id) if is_first else None
    )
    if mapped_answers is None:
        db.delete(attempt)
        db.commit()
        raise HTTPException(
            status_code=400,
            detail="Test attempt expired. Please start a new attempt.",
        )

    return mapped_answers, _attempt_deadline(attempt, test)


def _enforce_answer_count_limit(db: Session, test_id: int, answers: list) -> None:
    """Reject answer lists longer than the number of questions in the test."""
    question_count = (
        db.query(func.count(Question.id)).filter(Question.test_id == test_id).scalar()
        or 0
    )
    if len(answers) > question_count:
        raise HTTPException(
            status_code=422,
            detail=f"Too many answers submitted (maximum {question_count} for this test)",
        )


def _enforce_reattempt_limit(progress: dict) -> None:
    """Raise if the user has exhausted their allowed attempts."""
    if progress["total_used"] >= MAX_REATTEMPTS + 1:
        raise HTTPException(
            status_code=400,
            detail=f"Maximum attempts ({MAX_REATTEMPTS + 1}) reached for this test.",
        )


def _create_fresh_attempt(db: Session, user_id: int, test_id: int) -> TestAttempt:
    """Create and return a new in-progress TestAttempt."""
    attempt = TestAttempt(
        user_id=user_id,
        test_id=test_id,
        status=TestStatus.in_progress,
        started_at=datetime.now(timezone.utc),
    )
    db.add(attempt)
    db.commit()
    db.refresh(attempt)
    return attempt


def _upsert_answers(
    db: Session, attempt: TestAttempt, answers: list
) -> List[UserAnswer]:
    """Reconcile a complete answer snapshot and return newly created rows."""
    answers_by_question = {answer.question_id: answer for answer in answers}
    question_ids = set(answers_by_question)
    if question_ids:
        valid_question_ids = {
            row[0]
            for row in db.query(Question.id)
            .filter(
                Question.test_id == attempt.test_id,
                Question.id.in_(question_ids),
            )
            .all()
        }
        if question_ids - valid_question_ids:
            raise HTTPException(
                status_code=400,
                detail="One or more questions do not belong to this test",
            )

    existing_rows = (
        db.query(UserAnswer)
        .filter(UserAnswer.attempt_id == attempt.id)
        .all()
    )
    existing: dict[int, UserAnswer] = {}
    for row in existing_rows:
        if row.question_id not in question_ids:
            db.delete(row)
        else:
            existing[row.question_id] = row
    new_answers = []
    for ans in answers_by_question.values():
        if ans.question_id in existing:
            row = existing[ans.question_id]
            row.selected_answer = ans.selected_answer
            row.time_spent_seconds = ans.time_spent_seconds
        else:
            new_answers.append(
                UserAnswer(
                    attempt_id=attempt.id,
                    question_id=ans.question_id,
                    selected_answer=ans.selected_answer,
                    time_spent_seconds=ans.time_spent_seconds,
                )
            )
    return new_answers


def _persist_first_submission(
    db: Session,
    attempt: TestAttempt,
    answer_details: list,
    score: float,
    total_marks: float,
    submitted_at: datetime,
    *,
    commit: bool = True,
) -> dict:
    """Write scored UserAnswer rows and finalise the attempt for the leaderboard."""
    db.add_all(
        UserAnswer(
            attempt_id=attempt.id,
            question_id=detail["question_id"],
            selected_answer=detail["selected_answer"],
            is_correct=detail["is_correct"],
            marks_awarded=detail["marks_awarded"],
            time_spent_seconds=detail["time_spent_seconds"],
        )
        for detail in answer_details
    )
    attempt.status = TestStatus.submitted
    attempt.submitted_at = submitted_at
    attempt.score = score
    attempt.total_marks = total_marks
    if commit:
        db.commit()
        db.refresh(attempt)
    else:
        db.flush()
    return {**_attempt_out(attempt), "persisted": True}


def _handle_practice_submission(
    db: Session,
    current_user,
    test: Test,
    attempt: TestAttempt,
    test_id: int,
    attempt_id: int,
    answer_details: list,
    score: float,
    total_marks: float,
    submitted_at: datetime,
    previous_submission_count: int,
) -> dict:
    """Build a practice result payload, bump the practice counter, and delete the attempt."""
    progress_before = _attempt_progress(
        db, current_user.id, test_id, previous_submission_count
    )
    attempt_number = progress_before["total_used"] + 1
    attempts_remaining = max(0, MAX_REATTEMPTS + 1 - attempt_number)
    client_result_id = f"practice-{attempt_id}"

    result = _result_payload(
        attempt_id=client_result_id,
        client_result_id=client_result_id,
        attempt_number=attempt_number,
        attempts_remaining=attempts_remaining,
        counts_for_leaderboard=False,
        persisted=False,
        test=test,
        score=score,
        total_marks=total_marks,
        submitted_at=submitted_at,
        tab_violations=attempt.tab_violations,
        answer_details=answer_details,
        current_user=current_user,
        db=db,
    )

    _set_practice_count(
        db, current_user.id, test_id, progress_before["practice_count"] + 1
    )
    db.delete(attempt)
    db.commit()

    return {"id": client_result_id, "persisted": False, "result": result}


# ---------------------------------------------------------------------------
# Route handlers
# ---------------------------------------------------------------------------


def _handle_expired_start_attempt(
    db: Session,
    current_user,
    test: Test,
    attempt: TestAttempt,
) -> None:
    """Finalize an expired first attempt with saved answers, else delete it."""
    if attempt.status != TestStatus.in_progress:
        return

    is_first = _submitted_attempts_query(db, current_user.id, test.id).count() == 0
    saved_answers = (
        _load_gradeable_saved_answers(db, attempt.id) if is_first else None
    )
    if saved_answers is None:
        db.delete(attempt)
        db.flush()
        return

    submitted_at = _attempt_deadline(attempt, test)
    db.query(UserAnswer).filter(UserAnswer.attempt_id == attempt.id).delete(
        synchronize_session=False
    )
    score, total_marks, answer_details = _evaluate_submission(test, saved_answers)
    _persist_first_submission(
        db,
        attempt,
        answer_details,
        score,
        total_marks,
        submitted_at,
        commit=False,
    )


@router.post("/{test_id}/start", response_model=AttemptStartResponse)
def start_test(
    test_id: int, db: Session = Depends(get_db), current_user=Depends(require_aspirant)
):
    test = (
        db.query(Test).filter(Test.id == test_id, Test.is_published.is_(True)).first()
    )
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")

    db.query(User).filter(User.id == current_user.id).with_for_update().one()
    attempt = (
        db.query(TestAttempt)
        .filter(
            TestAttempt.user_id == current_user.id,
            TestAttempt.test_id == test_id,
            TestAttempt.status == TestStatus.in_progress,
        )
        .with_for_update(of=TestAttempt)
        .order_by(TestAttempt.id.desc())
        .first()
    )
    if attempt is not None and _is_attempt_expired(attempt, test):
        _handle_expired_start_attempt(db, current_user, test, attempt)
        attempt = None

    progress = _attempt_progress(db, current_user.id, test_id)
    if attempt is None:
        _enforce_reattempt_limit(progress)
        attempt = _create_fresh_attempt(db, current_user.id, test_id)

    saved_answers = (
        db.query(UserAnswer)
        .filter(UserAnswer.attempt_id == attempt.id)
        .order_by(UserAnswer.question_id)
        .all()
    )

    attempt_number = progress["total_used"] + 1
    max_attempts = MAX_REATTEMPTS + 1

    return {
        **_attempt_out(attempt),
        "server_time": datetime.now(timezone.utc),
        "answers": [
            {
                "question_id": answer.question_id,
                "selected_answer": answer.selected_answer,
                "time_spent_seconds": answer.time_spent_seconds,
            }
            for answer in saved_answers
        ],
        "attempt_number": attempt_number,
        "max_attempts": max_attempts,
    }


@router.get(
    "/{test_id}/attempt/{attempt_id}/questions",
    response_model=list[TestQuestionResponse],
)
def get_questions(
    test_id: int,
    attempt_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(require_aspirant),
):
    attempt = _get_user_attempt(db, current_user.id, test_id, attempt_id)
    if attempt.status == TestStatus.submitted:
        raise HTTPException(status_code=400, detail="Test already submitted")

    test = db.query(Test).filter(Test.id == test_id).first()
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")

    if _is_attempt_expired(attempt, test):
        raise HTTPException(
            status_code=400,
            detail="Test attempt expired. Please start a new attempt.",
        )

    questions = (
        db.query(Question)
        .filter(Question.test_id == test_id)
        .order_by(Question.order_index)
        .all()
    )

    return [
        {
            "id": q.id,
            "question_type": q.question_type,
            "question_text": q.question_text,
            "question_image_url": optimize_delivery_image_url(q.question_image_url),
            "options": q.options,
            "option_images": optimize_delivery_image_urls(q.option_images),
            "order_index": q.order_index,
            "marks": q.marks,
            "negative_marks": q.negative_marks,
            "subject": q.subject,
            "topic": q.topic,
        }
        for q in questions
    ]


@router.patch(
    "/{test_id}/attempt/{attempt_id}/violations",
    response_model=MessageResponse,
)
def update_violations(
    test_id: int,
    attempt_id: int,
    payload: ViolationUpdate,
    db: Session = Depends(get_db),
    current_user=Depends(require_aspirant),
):
    attempt = _require_active_attempt(db, current_user.id, test_id, attempt_id)

    values: dict[Any, Any] = {}
    for col, value in (
        (TestAttempt.tab_violations, payload.tab_violations),
        (TestAttempt.fullscreen_violations, payload.fullscreen_violations),
    ):
        if value is not None:
            current_val = func.coalesce(col, 0)
            values[col] = case((current_val < value, value), else_=current_val)

    if values:
        updated = (
            db.query(TestAttempt)
            .filter(
                TestAttempt.id == attempt.id,
                TestAttempt.status != TestStatus.submitted,
            )
            .update(values, synchronize_session=False)
        )
        if updated == 0:
            db.rollback()
            raise HTTPException(status_code=400, detail="Invalid attempt")
    db.commit()
    return {"message": "Updated"}


@router.post(
    "/{test_id}/attempt/{attempt_id}/save",
    response_model=MessageResponse,
)
def save_answers(
    test_id: int,
    attempt_id: int,
    payload: BulkAnswerSubmit,
    db: Session = Depends(get_db),
    current_user=Depends(require_aspirant),
):
    attempt = _require_active_attempt(
        db, current_user.id, test_id, attempt_id, for_update=True
    )

    test = db.query(Test).filter(Test.id == test_id).first()
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")

    if _is_attempt_expired(attempt, test):
        raise HTTPException(
            status_code=400,
            detail="Test attempt expired. Please start a new attempt.",
        )

    _enforce_answer_count_limit(db, test_id, payload.answers)

    if _has_previous_submission(db, current_user.id, test_id, attempt_id):
        return {"message": "Practice answers are kept in browser until submit"}

    new_answers = _upsert_answers(db, attempt, payload.answers)
    if new_answers:
        db.add_all(new_answers)
    db.commit()
    return {"message": "Saved"}


@router.post(
    "/{test_id}/attempt/{attempt_id}/submit",
    response_model=SubmitResponse,
)
def submit_test(
    test_id: int,
    attempt_id: int,
    payload: BulkAnswerSubmit,
    db: Session = Depends(get_db),
    current_user=Depends(require_aspirant),
):
    attempt = _require_active_attempt(
        db,
        current_user.id,
        test_id,
        attempt_id,
        for_update=True,
        submitted_detail="Already submitted",
    )

    test = db.query(Test).filter(Test.id == test_id).first()
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")

    _enforce_answer_count_limit(db, test_id, payload.answers)

    submitted_at = datetime.now(timezone.utc)
    previous_submission_count = _submitted_attempts_query(
        db, current_user.id, test_id
    ).count()
    is_first = previous_submission_count == 0
    answers_to_grade = payload.answers

    if _is_attempt_expired(attempt, test, now=submitted_at):
        answers_to_grade, submitted_at = _resolve_expired_submission(
            db, attempt, test, is_first
        )

    _enforce_reattempt_limit(
        _attempt_progress(db, current_user.id, test_id, previous_submission_count)
    )

    db.query(UserAnswer).filter(UserAnswer.attempt_id == attempt_id).delete(
        synchronize_session=False
    )

    score, total_marks, answer_details = _evaluate_submission(test, answers_to_grade)
    is_first = previous_submission_count == 0
    if is_first:
        return _persist_first_submission(
            db, attempt, answer_details, score, total_marks, submitted_at
        )

    return _handle_practice_submission(
        db, current_user, test, attempt, test_id, attempt_id,
        answer_details, score, total_marks, submitted_at,
        previous_submission_count,
    )
