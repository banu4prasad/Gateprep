from datetime import datetime, timezone
from fastapi import APIRouter, Depends
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.models import (
    Question,
    Test,
    TestAttempt,
    TestStatus,
    UserAnswer,
    UserRole,
)
from app.api.routes.tests.attempts import _attempt_deadline, _is_attempt_expired
from app.api.routes.tests.helpers import (
    MAX_REATTEMPTS,
    _attempt_progress,
    _first_submitted_attempt,
    _percentage,
    _submitted_attempts_query,
)
from app.api.routes.tests.schemas import (
    HistoryResponse,
    InProgressAttemptResponse,
    MyAttemptResponse,
)

router = APIRouter()


def _as_utc(value: datetime | None) -> datetime:
    if value is None:
        return datetime.min.replace(tzinfo=timezone.utc)
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


@router.get("/{test_id}/my-attempts", response_model=list[MyAttemptResponse])
def my_attempts(
    test_id: int, db: Session = Depends(get_db), current_user=Depends(get_current_user)
):
    first_attempt = _first_submitted_attempt(db, current_user.id, test_id)
    if not first_attempt:
        return []

    submitted_count = _submitted_attempts_query(db, current_user.id, test_id).count()
    progress = _attempt_progress(db, current_user.id, test_id, submitted_count)

    return [
        {
            "attempt_id": first_attempt.id,
            "attempt_number": 1,
            "counts_for_leaderboard": True,
            "is_first": True,
            "status": first_attempt.status,
            "score": first_attempt.score,
            "total_marks": first_attempt.total_marks,
            "percentage": _percentage(
                first_attempt.score, first_attempt.total_marks, 1
            ),
            "started_at": first_attempt.started_at,
            "submitted_at": first_attempt.submitted_at,
            "attempts_remaining": max(0, MAX_REATTEMPTS + 1 - progress["total_used"]),
        }
    ]


@router.get("/my/history", response_model=list[HistoryResponse])
def my_history(db: Session = Depends(get_db), current_user=Depends(get_current_user)):
    attempts = (
        db.query(TestAttempt)
        .filter(
            TestAttempt.user_id == current_user.id,
            TestAttempt.status == TestStatus.submitted,
        )
        .order_by(TestAttempt.id.asc())
        .all()
    )

    first_by_test: dict[int, TestAttempt] = {}
    for attempt in attempts:
        first_by_test.setdefault(attempt.test_id, attempt)

    first_attempts = sorted(
        first_by_test.values(),
        key=lambda a: _as_utc(a.started_at or a.submitted_at),
        reverse=True,
    )

    return [
        {
            "id": a.id,
            "test_id": a.test_id,
            "status": a.status,
            "started_at": a.started_at,
            "submitted_at": a.submitted_at,
            "score": a.score,
            "total_marks": a.total_marks,
            "tab_violations": a.tab_violations,
            "fullscreen_violations": a.fullscreen_violations,
        }
        for a in first_attempts
    ]


@router.get("/my/in-progress", response_model=list[InProgressAttemptResponse])
def my_in_progress_attempts(
    db: Session = Depends(get_db), current_user=Depends(get_current_user)
):
    """Return active, unexpired in-progress attempts for the current user."""
    query = (
        db.query(TestAttempt, Test)
        .join(Test, TestAttempt.test_id == Test.id)
        .filter(
            TestAttempt.user_id == current_user.id,
            TestAttempt.status == TestStatus.in_progress,
        )
    )
    if current_user.role != UserRole.admin:
        query = query.filter(Test.is_published.is_(True))

    now = datetime.now(timezone.utc)
    rows = query.order_by(TestAttempt.started_at.desc(), TestAttempt.id.desc()).all()

    active_rows: list[tuple[TestAttempt, Test, datetime]] = []
    for attempt, test in rows:
        if attempt.started_at is None:
            continue
        if _is_attempt_expired(attempt, test, now=now):
            continue
        active_rows.append((attempt, test, _attempt_deadline(attempt, test)))

    if not active_rows:
        return []

    attempt_ids = [attempt.id for attempt, _, _ in active_rows]
    test_ids = list({test.id for _, test, _ in active_rows})

    answered_counts = {
        attempt_id: count
        for attempt_id, count in db.query(
            UserAnswer.attempt_id, func.count(UserAnswer.id)
        )
        .filter(
            UserAnswer.attempt_id.in_(attempt_ids),
            UserAnswer.selected_answer.is_not(None),
            func.trim(UserAnswer.selected_answer) != "",
        )
        .group_by(UserAnswer.attempt_id)
        .all()
    }
    question_counts = {
        test_id: count
        for test_id, count in db.query(Question.test_id, func.count(Question.id))
        .filter(Question.test_id.in_(test_ids))
        .group_by(Question.test_id)
        .all()
    }
    submitted_test_ids = {
        row[0]
        for row in db.query(TestAttempt.test_id)
        .filter(
            TestAttempt.user_id == current_user.id,
            TestAttempt.test_id.in_(test_ids),
            TestAttempt.status == TestStatus.submitted,
        )
        .distinct()
        .all()
    }

    return [
        {
            "attempt_id": attempt.id,
            "test_id": test.id,
            "test_title": test.title,
            "started_at": attempt.started_at,
            "expires_at": expires_at,
            "duration_minutes": test.duration_minutes,
            "question_count": question_counts.get(test.id, 0),
            "answered_count": answered_counts.get(attempt.id, 0),
            "is_practice": test.id in submitted_test_ids,
        }
        for attempt, test, expires_at in active_rows
    ]
