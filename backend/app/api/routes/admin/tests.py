import logging
from collections.abc import Sequence
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.database import get_db
from app.models.models import Question, Test, TestAttempt, TestSeries, UserAnswer
from app.services.cloudinary_service import (
    cloudinary_public_id_from_url,
    delete_image,
)
from .helpers import _test_has_attempts, record_admin_audit
from .schemas import (
    AdminMessageOut,
    AdminTestCreateOut,
    AdminTestOut,
    AdminTestUpdateOut,
    TestCreate,
    TestPatch,
)

router = APIRouter()
logger = logging.getLogger(__name__)


def _serialize_admin_test(test: Test, question_count: int) -> dict:
    return {
        "id": test.id,
        "title": test.title,
        "description": test.description,
        "duration_minutes": test.duration_minutes,
        "total_marks": test.total_marks,
        "question_count": question_count,
        "series_id": test.series_id,
        "series_order": test.series_order,
        "is_published": test.is_published,
        "created_at": test.created_at,
        "category": test.category,
        "series_name": test.series_name,
        "test_type": test.test_type,
        "subject": test.subject,
    }


def _ensure_series_exists(db: Session, series_id: Optional[int]) -> None:
    if series_id is None:
        return
    exists = db.query(TestSeries.id).filter(TestSeries.id == series_id).first()
    if exists is None:
        raise HTTPException(status_code=404, detail="Test series not found")


def _safe_delete_images(public_ids: Sequence[str | None]) -> None:
    """Delete Cloudinary assets by public ID, logging instead of propagating errors."""
    for public_id in dict.fromkeys(pid for pid in public_ids if pid):
        try:
            delete_image(public_id)
        except Exception:
            logger.exception("Failed to delete Cloudinary asset %s", public_id)


@router.get("/tests", response_model=list[AdminTestOut])
def list_tests(db: Session = Depends(get_db), _=Depends(require_admin)):
    results = (
        db.query(Test, func.count(Question.id).label("question_count"))
        .outerjoin(Question, Test.id == Question.test_id)
        .group_by(Test.id)
        .order_by(Test.created_at.desc())
        .all()
    )
    return [_serialize_admin_test(test, count) for test, count in results]


@router.get("/tests/{test_id}", response_model=AdminTestOut)
def get_test(test_id: int, db: Session = Depends(get_db), _=Depends(require_admin)):
    test = db.query(Test).filter(Test.id == test_id).first()
    if not test:
        raise HTTPException(status_code=404, detail="Not found")
    question_count = (
        db.query(func.count(Question.id)).filter(Question.test_id == test_id).scalar()
        or 0
    )
    return _serialize_admin_test(test, question_count)


@router.post("/tests", status_code=201, response_model=AdminTestCreateOut)
def create_test(
    payload: TestCreate,
    request: Request,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    _ensure_series_exists(db, payload.series_id)

    test = Test(
        title=payload.title,
        description=payload.description,
        duration_minutes=payload.duration_minutes,
        total_marks=0.0,
        series_id=payload.series_id,
        series_order=payload.series_order,
        category=payload.category,
        series_name=payload.series_name,
        test_type=payload.test_type,
        subject=payload.subject,
        created_by=current.id,
        is_published=False,
    )
    db.add(test)
    db.flush()
    record_admin_audit(
        db,
        actor_user_id=current.id,
        action="test.created",
        target_type="test",
        target_id=test.id,
        details={"title": test.title},
        request=request,
    )
    db.commit()
    db.refresh(test)

    return {
        "id": test.id,
        "title": test.title,
        "question_count": 0,
        "total_marks": 0.0,
    }


@router.patch("/tests/{test_id}", response_model=AdminTestUpdateOut)
def update_test(
    test_id: int,
    payload: TestPatch,
    request: Request,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    test = db.query(Test).filter(Test.id == test_id).with_for_update().first()
    if not test:
        raise HTTPException(status_code=404, detail="Not found")

    if payload.is_published is True and not test.is_published:
        has_question = (
            db.query(Question.id).filter(Question.test_id == test_id).first()
            is not None
        )
        if not has_question:
            raise HTTPException(
                status_code=400,
                detail="Cannot publish a test with 0 questions. Please add questions first.",
            )

    # exclude_unset (not exclude_none): an explicit null clears a nullable column.
    # Null for NOT NULL columns is rejected by TestPatch before we get here.
    update_data = payload.model_dump(exclude_unset=True)
    if (
        "duration_minutes" in update_data
        and update_data["duration_minutes"] != test.duration_minutes
        and _test_has_attempts(db, test_id)
    ):
        raise HTTPException(
            status_code=409,
            detail="Cannot change duration after a test has attempts",
        )
    if "series_id" in update_data:
        _ensure_series_exists(db, update_data["series_id"])

    for key, val in update_data.items():
        if hasattr(test, key):
            setattr(test, key, val)
    record_admin_audit(
        db,
        actor_user_id=current.id,
        action="test.updated",
        target_type="test",
        target_id=test.id,
        details={"fields": sorted(update_data.keys())},
        request=request,
    )
    db.commit()
    return {"message": "Updated", "is_published": test.is_published}


@router.delete("/tests/{test_id}", response_model=AdminMessageOut)
def delete_test(
    test_id: int,
    background_tasks: BackgroundTasks,
    request: Request,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    test = db.query(Test).filter(Test.id == test_id).with_for_update().first()
    if not test:
        raise HTTPException(status_code=404, detail="Not found")

    if _test_has_attempts(db, test_id):
        raise HTTPException(
            status_code=409,
            detail="Cannot delete a test that already has attempts",
        )

    # Only the image columns: full Question rows carry question_text and options.
    question_rows = (
        db.query(Question.question_image_id, Question.option_images)
        .filter(Question.test_id == test_id)
        .all()
    )
    image_public_ids: list[str] = []
    for question_image_id, option_images in question_rows:
        if question_image_id:
            image_public_ids.append(question_image_id)
        for image_url in (option_images or {}).values():
            public_id = cloudinary_public_id_from_url(image_url)
            if public_id:
                image_public_ids.append(public_id)

    # Subqueries keep this a single SQL statement each (no id lists in Python);
    # synchronize_session=False stops SQLAlchemy fetching every deleted row back.
    question_ids = select(Question.id).where(Question.test_id == test_id)
    attempt_ids = select(TestAttempt.id).where(TestAttempt.test_id == test_id)
    db.execute(
        delete(UserAnswer)
        .where(UserAnswer.question_id.in_(question_ids))
        .execution_options(synchronize_session=False)
    )
    db.execute(
        delete(UserAnswer)
        .where(UserAnswer.attempt_id.in_(attempt_ids))
        .execution_options(synchronize_session=False)
    )

    deleted_title = test.title
    db.delete(test)
    record_admin_audit(
        db,
        actor_user_id=current.id,
        action="test.deleted",
        target_type="test",
        target_id=test_id,
        details={"title": deleted_title},
        request=request,
    )
    db.commit()

    # After commit and after the response: a Cloudinary failure or slow loop can
    # no longer 500/504 a delete that already happened.
    if image_public_ids:
        background_tasks.add_task(_safe_delete_images, image_public_ids)

    return {"message": "Deleted"}
