from datetime import datetime
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import get_optional_current_user, require_admin, require_aspirant
from app.core.cache_utils import clear_catalog_cache_after_write
from app.core.database import get_db
from app.models.models import Question, Test, TestAttempt, TestSeries, TestStatus, UserRole

router = APIRouter(prefix="/series", tags=["Test Series"])


def _get_series_or_404(db: Session, series_id: int) -> TestSeries:
    series = db.query(TestSeries).filter(TestSeries.id == series_id).first()
    if not series:
        raise HTTPException(status_code=404, detail="Series not found")
    return series


def _build_question_count_subquery(db: Session, series_id: int):
    """Question counts per published test, scoped to a single series."""
    return (
        db.query(
            Question.test_id.label("test_id"),
            func.count(Question.id).label("q_count"),
        )
        .join(Test, Test.id == Question.test_id)
        .filter(Test.series_id == series_id, Test.is_published.is_(True))
        .group_by(Question.test_id)
        .subquery()
    )


def _serialize_series_test(test, question_count, attempt_id, score):
    return {
        "id": test.id,
        "title": test.title,
        "description": test.description,
        "duration_minutes": test.duration_minutes,
        "total_marks": test.total_marks,
        "question_count": question_count,
        "series_order": test.series_order,
        "is_completed": attempt_id is not None,
        "attempt_id": attempt_id,
        "score": score,
    }


def _build_series_tests_response(series: TestSeries, results) -> dict:
    tests = [
        _serialize_series_test(test, question_count, attempt_id, score)
        for test, question_count, attempt_id, score in results
    ]
    return {
        "series": {
            "id": series.id,
            "title": series.title,
            "description": series.description,
        },
        "tests": tests,
    }


class SeriesCreate(BaseModel):
    # strip_whitespace runs before the length checks, so "   " is rejected (422)
    # and over-long input never reaches the DB column limit.
    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ]
    # Blank descriptions are normalised to None.
    description: Annotated[
        Optional[Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]],
        AfterValidator(lambda v: v or None),
    ] = None


class SeriesOut(BaseModel):
    id: int
    title: str
    description: Optional[str] = None
    test_count: int = 0
    completed_count: int = 0
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class SeriesSummary(BaseModel):
    id: int
    title: str
    description: Optional[str] = None


class SeriesTestItem(BaseModel):
    id: int
    title: str
    description: Optional[str] = None
    duration_minutes: int
    total_marks: Optional[float] = None
    question_count: int
    series_order: Optional[int] = None
    is_completed: bool
    attempt_id: Optional[int] = None
    score: Optional[float] = None


class SeriesTestsResponse(BaseModel):
    series: SeriesSummary
    tests: list[SeriesTestItem]


class SeriesMessageResponse(BaseModel):
    message: str


def _get_completed_tests_subquery(db: Session, user_id: int):
    """Builds a subquery to count completed tests for a given user per series."""
    return (
        db.query(
            Test.series_id.label("series_id"),
            func.count(func.distinct(TestAttempt.test_id)).label("completed_count"),
        )
        .join(
            TestAttempt,
            (TestAttempt.test_id == Test.id)
            & (TestAttempt.status == TestStatus.submitted)
            & (TestAttempt.user_id == user_id),
        )
        .filter(Test.is_published.is_(True), Test.series_id.isnot(None))
        .group_by(Test.series_id)
        .subquery()
    )


def _fetch_series_for_user(
    db: Session, user_id: int, *, include_empty: bool = False
) -> list[dict]:
    """Fetches series with test counts and completed test counts for an authenticated user."""
    completed_subquery = _get_completed_tests_subquery(db, user_id)
    query = (
        db.query(
            TestSeries,
            func.count(Test.id).label("test_count"),
            func.coalesce(completed_subquery.c.completed_count, 0).label(
                "completed_count"
            ),
        )
        .outerjoin(
            Test, (Test.series_id == TestSeries.id) & (Test.is_published.is_(True))
        )
        .outerjoin(completed_subquery, completed_subquery.c.series_id == TestSeries.id)
        .group_by(TestSeries.id, completed_subquery.c.completed_count)
    )
    if not include_empty:
        query = query.having(func.count(Test.id) > 0)
    results = query.order_by(TestSeries.created_at.desc()).all()

    return [
        {
            "id": s.id,
            "title": s.title,
            "description": s.description,
            "test_count": test_count,
            "completed_count": completed_count,
            "created_at": s.created_at,
        }
        for s, test_count, completed_count in results
    ]


def _fetch_series_unauth(db: Session) -> list[dict]:
    """Fetches series with at least one published test for an unauthenticated user."""
    results = (
        db.query(TestSeries, func.count(Test.id).label("test_count"))
        .outerjoin(
            Test, (Test.series_id == TestSeries.id) & (Test.is_published.is_(True))
        )
        .group_by(TestSeries.id)
        .having(func.count(Test.id) > 0)
        .order_by(TestSeries.created_at.desc())
        .all()
    )

    return [
        {
            "id": s.id,
            "title": s.title,
            "description": s.description,
            "test_count": test_count,
            "completed_count": 0,
            "created_at": s.created_at,
        }
        for s, test_count in results
    ]


@router.get("", response_model=list[SeriesOut])
def list_series(
    db: Session = Depends(get_db), current_user=Depends(get_optional_current_user)
):
    """List available test series with published tests (admins also see empty series)."""
    if current_user:
        return _fetch_series_for_user(
            db,
            current_user.id,
            include_empty=(current_user.role == UserRole.admin),
        )
    return _fetch_series_unauth(db)


@router.get("/{series_id}/tests", response_model=SeriesTestsResponse)
def get_series_tests(
    series_id: int,
    db: Session = Depends(get_db),
    current_user=Depends(require_aspirant),
):
    series = _get_series_or_404(db, series_id)
    question_counts = _build_question_count_subquery(db, series_id)
    first_attempt_ids = (
        db.query(
            TestAttempt.test_id.label("test_id"),
            func.min(TestAttempt.id).label("attempt_id"),
        )
        .join(Test, Test.id == TestAttempt.test_id)
        .filter(
            Test.series_id == series_id,
            Test.is_published.is_(True),
            TestAttempt.user_id == current_user.id,
            TestAttempt.status == TestStatus.submitted,
        )
        .group_by(TestAttempt.test_id)
        .subquery()
    )

    results = (
        db.query(
            Test,
            func.coalesce(question_counts.c.q_count, 0).label("question_count"),
            TestAttempt.id.label("attempt_id"),
            TestAttempt.score.label("score"),
        )
        .outerjoin(question_counts, question_counts.c.test_id == Test.id)
        .outerjoin(
            first_attempt_ids,
            first_attempt_ids.c.test_id == Test.id,
        )
        .outerjoin(
            TestAttempt,
            TestAttempt.id == first_attempt_ids.c.attempt_id,
        )
        .filter(Test.series_id == series_id, Test.is_published.is_(True))
        # series_order is NOT NULL, so ties (e.g. the default 0) are the real
        # instability; Test.id makes the order deterministic.
        .order_by(Test.series_order.asc(), Test.id.asc())
        .all()
    )
    if not results and current_user.role != UserRole.admin:
        raise HTTPException(status_code=404, detail="Series not found")

    return _build_series_tests_response(series, results)


@router.post("", status_code=201, response_model=SeriesOut)
def create_series(
    payload: SeriesCreate, db: Session = Depends(get_db), current=Depends(require_admin)
):
    s = TestSeries(
        title=payload.title, description=payload.description, created_by=current.id
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    return SeriesOut(
        id=s.id,
        title=s.title,
        description=s.description,
        test_count=0,
        completed_count=0,
        created_at=s.created_at,
    )


@router.delete(
    "/{series_id}",
    response_model=SeriesMessageResponse,
    dependencies=[Depends(clear_catalog_cache_after_write)],
)
def delete_series(
    series_id: int, db: Session = Depends(get_db), _=Depends(require_admin)
):
    s = _get_series_or_404(db, series_id)
    # Unlink tests from series and reset their ordering. series_order is NOT NULL
    # (default 0), so reset to 0 rather than None.
    db.query(Test).filter(Test.series_id == series_id).update(
        {"series_id": None, "series_order": 0},
        synchronize_session=False,
    )
    db.delete(s)
    db.commit()
    return {"message": "Deleted"}
