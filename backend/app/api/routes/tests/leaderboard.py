from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi_cache.decorator import cache
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, joinedload

from app.api.deps import require_aspirant
from app.api.routes.tests.schemas import LeaderboardResponse
from app.core.database import get_db
from app.models.models import Test, TestAttempt, TestStatus, UserRole

router = APIRouter()
DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 100
LEADERBOARD_CACHE_NAMESPACE = "leaderboard"
LEADERBOARD_CACHE_SECONDS = 60


def _leaderboard_cache_key_builder(
    func, namespace="", *, request=None, response=None, args=None, kwargs=None
):
    args = args or ()
    kwargs = kwargs or {}

    test_id = kwargs.get("test_id")
    if test_id is None and request is not None:
        test_id = request.path_params.get("test_id")
    if test_id is None and args:
        test_id = args[0]

    query_params = getattr(request, "query_params", {})
    limit = kwargs.get("limit")
    if limit is None:
        limit = query_params.get("limit", DEFAULT_PAGE_SIZE)
    offset = kwargs.get("offset")
    if offset is None:
        offset = query_params.get("offset", 0)
    return (
        f"{namespace}:{func.__module__}:{func.__name__}:test:{test_id}"
        f":limit:{limit}:offset:{offset}"
    )


def _first_attempt_ids_subquery(db: Session, test_id: int):
    return (
        db.query(func.min(TestAttempt.id).label("attempt_id"))
        .filter(
            TestAttempt.test_id == test_id,
            TestAttempt.status == TestStatus.submitted,
        )
        .group_by(TestAttempt.user_id)
        .subquery()
    )


@cache(
    expire=LEADERBOARD_CACHE_SECONDS,
    namespace=LEADERBOARD_CACHE_NAMESPACE,
    key_builder=_leaderboard_cache_key_builder,
)
def _get_shared_leaderboard(
    test_id: int,
    limit: int,
    offset: int,
    db: Session,
):
    test = (
        db.query(Test)
        .filter(Test.id == test_id, Test.is_published.is_(True))
        .first()
    )
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")

    first_attempt_ids = _first_attempt_ids_subquery(db, test_id)
    first_attempts = db.query(TestAttempt).join(
        first_attempt_ids, TestAttempt.id == first_attempt_ids.c.attempt_id
    )
    total_participants = (
        db.query(func.count()).select_from(first_attempt_ids).scalar() or 0
    )
    page_attempts = (
        first_attempts.options(joinedload(TestAttempt.user))
        .order_by(func.coalesce(TestAttempt.score, 0.0).desc(), TestAttempt.id.asc())
        .offset(offset)
        .limit(limit)
        .all()
    )

    leaderboard = []
    for rank, attempt in enumerate(page_attempts, offset + 1):
        score = attempt.score or 0.0
        pct = round(score / attempt.total_marks * 100, 1) if attempt.total_marks else 0
        leaderboard.append(
            {
                "rank": rank,
                "user_id": attempt.user_id,
                "full_name": attempt.user.full_name,
                "score": attempt.score,
                "total_marks": attempt.total_marks,
                "percentage": pct,
                "submitted_at": attempt.submitted_at,
                "tab_violations": attempt.tab_violations,
            }
        )

    return {
        "test_id": test_id,
        "test_title": test.title,
        "total_participants": total_participants,
        "limit": limit,
        "offset": offset,
        "leaderboard": leaderboard,
    }


@router.get("/{test_id}/leaderboard", response_model=LeaderboardResponse)
async def get_leaderboard(
    test_id: int,
    response: Response,
    limit: int = Query(default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    current_user=Depends(require_aspirant),
):
    shared = await _get_shared_leaderboard(
        test_id=test_id,
        limit=limit,
        offset=offset,
        db=db,
    )
    if not isinstance(shared, dict):
        raise RuntimeError("Unexpected leaderboard cache response")

    is_admin = current_user.role == UserRole.admin
    stamped_entries = []
    current_user_rank: int | None = None
    for entry in shared["leaderboard"]:
        is_owner = entry["user_id"] == current_user.id
        if is_owner:
            current_user_rank = entry["rank"]
        stamped_entries.append(
            {
                **{k: v for k, v in entry.items() if k != "user_id"},
                "tab_violations": (
                    entry["tab_violations"] if (is_owner or is_admin) else None
                ),
                "is_current_user": is_owner,
            }
        )

    if current_user_rank is None:
        # Mathematically identical to selecting min(id) per user and filtering
        # by user_id, using ix_test_attempts_test_id_status_user_id directly.
        current_attempt = (
            db.query(TestAttempt)
            .filter(
                TestAttempt.test_id == test_id,
                TestAttempt.user_id == current_user.id,
                TestAttempt.status == TestStatus.submitted,
            )
            .order_by(TestAttempt.id.asc())
            .first()
        )
        if current_attempt:
            first_attempt_ids = _first_attempt_ids_subquery(db, test_id)
            first_attempts = db.query(TestAttempt).join(
                first_attempt_ids, TestAttempt.id == first_attempt_ids.c.attempt_id
            )
            current_score = current_attempt.score or 0.0
            score_before = func.coalesce(TestAttempt.score, 0.0)
            current_user_rank = (
                first_attempts.filter(
                    or_(
                        score_before > current_score,
                        and_(
                            score_before == current_score,
                            TestAttempt.id < current_attempt.id,
                        ),
                    )
                ).count()
                + 1
            )

    response.headers["Cache-Control"] = f"private, max-age={LEADERBOARD_CACHE_SECONDS}"
    return {
        "test_id": shared["test_id"],
        "test_title": shared["test_title"],
        "total_participants": shared["total_participants"],
        "current_user_rank": current_user_rank,
        "limit": shared["limit"],
        "offset": shared["offset"],
        "leaderboard": stamped_entries,
    }
