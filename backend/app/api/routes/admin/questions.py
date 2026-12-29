import json
import logging
from collections.abc import Sequence
from typing import Any, List

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.core.database import get_db
from app.models.models import Question, QuestionType, Test, UserAnswer
from app.services.cloudinary_service import (
    cloudinary_public_id_from_url,
    delete_image,
    upload_image,
)
from app.core.limiter import get_real_client_ip
from .helpers import _question_out, _test_has_attempts, read_upload_bytes, record_admin_audit
from .schemas import QuestionFileImport, QuestionIn, QuestionsBulk

router = APIRouter()
logger = logging.getLogger(__name__)
VALID_OPTION_TARGETS = {"A", "B", "C", "D"}
MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024
MAX_IMAGE_FILE_BYTES = 3 * 1024 * 1024
MAX_IMPORT_QUESTIONS = 500


def _safe_delete_images(public_ids: Sequence[str | None]) -> None:
    """Delete Cloudinary assets by public ID, logging instead of propagating errors."""
    for public_id in dict.fromkeys(pid for pid in public_ids if pid):
        try:
            delete_image(public_id)
        except Exception:
            logger.exception("Failed to delete Cloudinary asset %s", public_id)


def _normalize_image_target(target: str) -> str:
    """Validate and normalize an image target ('question' or 'A'/'B'/'C'/'D')."""
    if target == "question":
        return "question"
    upper = target.upper()
    if upper in VALID_OPTION_TARGETS:
        return upper
    raise HTTPException(
        status_code=400, detail="target must be 'question' or A/B/C/D"
    )


def _collect_option_image_public_ids(option_images: dict | None) -> list[str]:
    """Return deduplicated Cloudinary public IDs from a question's option_images."""
    public_ids: list[str] = []
    for image_url in (option_images or {}).values():
        public_id = cloudinary_public_id_from_url(image_url)
        if public_id and public_id not in public_ids:
            public_ids.append(public_id)
    return public_ids


def _collect_question_image_public_ids(question: Question) -> list[str]:
    """Return deduplicated Cloudinary public IDs for a question and its options."""
    candidates = [
        question.question_image_id,
        *_collect_option_image_public_ids(question.option_images),
    ]
    return list(dict.fromkeys(pid for pid in candidates if pid))


def _test_exists(db: Session, test_id: int) -> bool:
    """Check whether a Test exists without leaving a read transaction open."""
    exists = db.query(Test.id).filter(Test.id == test_id).first() is not None
    db.rollback()
    return exists


def _ensure_test_not_frozen_for_import(db: Session, test_id: int) -> None:
    """Fail fast before reading/parsing an upload when a test is missing or attempted."""
    exists = db.query(Test.id).filter(Test.id == test_id).first() is not None
    if not exists:
        db.rollback()
        raise HTTPException(status_code=404, detail="Not found")
    has_attempts = _test_has_attempts(db, test_id)
    db.rollback()
    if has_attempts:
        raise HTTPException(
            status_code=409,
            detail="Cannot import questions into a test that already has attempts",
        )


def _as_float(value: float | None) -> float | None:
    return None if value is None else float(value)


def _question_scoring_or_content_changed(
    question: Question, payload: QuestionIn
) -> bool:
    """Return True if any scoring or question-content field differs from stored state."""
    return (
        QuestionType(payload.question_type) != question.question_type
        or payload.question_text != question.question_text
        or (payload.options or []) != (question.options or [])
        or payload.correct_answer != question.correct_answer
        or _as_float(payload.marks) != _as_float(question.marks)
        or _as_float(payload.negative_marks) != _as_float(question.negative_marks)
    )

def _questions_from_json_root(data: Any) -> list[Any]:
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        questions = data.get("questions")
        if isinstance(questions, list):
            return questions
        raise HTTPException(
            status_code=400,
            detail='JSON object must contain a "questions" key with a list value',
        )
    raise HTTPException(
        status_code=400,
        detail='JSON root must be a questions array or an object containing a "questions" array',
    )

def _format_question_validation_errors(
    question_index: int, exc: ValidationError
) -> list[dict]:
    errors = []
    for error in exc.errors():
        loc = ".".join(str(part) for part in error.get("loc", ())) or "question"
        errors.append(
            {
                "question_index": question_index,
                "field": loc,
                "message": error.get("msg", "Invalid value"),
            }
        )
    return errors

def _get_existing_question_count(db: Session, test_id: int) -> int:
    """Return the number of questions already associated with a test."""
    return (
        db.query(func.count(Question.id)).filter(Question.test_id == test_id).scalar()
        or 0
    )

def _get_max_question_order(db: Session, test_id: int) -> int:
    """Return the highest question order for a test, or -1 when it is empty."""
    return (
        db.query(func.coalesce(func.max(Question.order_index), -1))
        .filter(Question.test_id == test_id)
        .scalar()
    )

def _insert_questions(
    db: Session, test_id: int, questions: List[QuestionIn], start_index: int
) -> float:
    """Create Question rows and return the total marks added."""
    total_marks = 0.0
    for idx, q in enumerate(questions):
        db.add(
            Question(
                test_id=test_id,
                question_type=QuestionType(q.question_type),
                question_text=q.question_text,
                options=q.options,
                correct_answer=q.correct_answer,
                marks=q.marks,
                negative_marks=q.negative_marks,
                subject=q.subject,
                topic=q.topic,
                order_index=start_index + idx,
            )
        )
        total_marks += q.marks
    return total_marks

def _apply_question_payload(question: Question, payload: QuestionIn) -> list[str]:
    """Apply payload fields onto an existing Question and return stale image IDs."""
    stale_image_ids: list[str] = []
    if payload.question_type == "nat":
        stale_image_ids = _collect_option_image_public_ids(question.option_images)
    question.question_type = QuestionType(payload.question_type)
    question.question_text = payload.question_text
    question.options = payload.options
    question.correct_answer = payload.correct_answer
    question.marks = payload.marks
    if payload.negative_marks is None:
        raise ValueError("negative_marks must be resolved before persisting")
    question.negative_marks = payload.negative_marks
    question.subject = payload.subject
    question.topic = payload.topic
    if question.question_type == QuestionType.nat:
        question.option_images = None
    return stale_image_ids


def _sum_test_marks(db: Session, test_id: int) -> float:
    """Compute the authoritative total_marks for a test from its Question rows."""
    return float(
        db.query(func.coalesce(func.sum(Question.marks), 0.0))
        .filter(Question.test_id == test_id)
        .scalar()
        or 0.0
    )



def _parse_json_bytes(contents: bytes) -> list:
    """Decode bytes to UTF-8, parse JSON, and extract the questions array."""
    try:
        decoded = contents.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="JSON file must be UTF-8 encoded")

    try:
        raw_data = json.loads(decoded)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid JSON syntax at line {exc.lineno}, column {exc.colno}: {exc.msg}",
        )

    raw_questions = _questions_from_json_root(raw_data)
    if not raw_questions:
        raise HTTPException(
            status_code=400, detail="JSON file does not contain any questions"
        )
    if len(raw_questions) > MAX_IMPORT_QUESTIONS:
        raise HTTPException(
            status_code=422,
            detail=f"Too many questions in import file. Maximum allowed is {MAX_IMPORT_QUESTIONS}.",
        )

    return raw_questions

def _validate_raw_questions(raw_questions: list) -> list[QuestionFileImport]:
    """Validate each raw question dict and return parsed models, or raise on errors."""
    validated: list[QuestionFileImport] = []
    errors: list[dict] = []
    for idx, raw_question in enumerate(raw_questions, start=1):
        if not isinstance(raw_question, dict):
            errors.append(
                {
                    "question_index": idx,
                    "field": "question",
                    "message": "Each question must be a JSON object",
                }
            )
            continue
        try:
            validated.append(QuestionFileImport.model_validate(raw_question))
        except ValidationError as exc:
            errors.extend(_format_question_validation_errors(idx, exc))

    if errors:
        raise HTTPException(
            status_code=422,
            detail={
                "message": f"Validation failed for {len(errors)} field(s)",
                "errors": errors,
            },
        )

    return validated

def _persist_imported_questions(
    db: Session,
    test_id: int,
    questions: list[QuestionFileImport],
    *,
    actor_user_id: int | None = None,
    client_ip: str | None = None,
) -> tuple[int, int]:
    """Bulk-insert validated questions into a locked test. Returns (imported_count, new_total)."""
    test = db.query(Test).filter(Test.id == test_id).with_for_update().first()
    if not test:
        raise HTTPException(status_code=404, detail="Not found")
    if _test_has_attempts(db, test.id):
        raise HTTPException(
            status_code=409,
            detail="Cannot import questions into a test that already has attempts",
        )

    existing = _get_existing_question_count(db, test.id)
    max_order = _get_max_question_order(db, test.id)
    new_rows = []
    total_marks = 0.0
    for question in questions:
        order_index = question.order_index
        if order_index is None:
            max_order += 1
            order_index = max_order
        else:
            max_order = max(max_order, order_index)
        new_rows.append(
            Question(
                test_id=test.id,
                question_type=question.question_type,
                question_text=question.question_text,
                options=question.options,
                correct_answer=question.correct_answer,
                marks=question.marks,
                negative_marks=question.negative_marks,
                order_index=order_index,
                subject=question.subject,
                topic=question.topic,
            )
        )
        total_marks += question.marks

    try:
        db.add_all(new_rows)
        test.total_marks = (test.total_marks or 0.0) + total_marks
        record_admin_audit(
            db,
            actor_user_id=actor_user_id,
            action="question.imported",
            target_type="test",
            target_id=test.id,
            details={"count": len(questions)},
            client_ip=client_ip,
        )
        db.commit()
    except Exception:
        db.rollback()
        raise

    return len(questions), existing + len(questions)


@router.get("/tests/{test_id}/questions")
def get_questions(
    test_id: int, db: Session = Depends(get_db), _=Depends(require_admin)
):
    test = db.query(Test).filter(Test.id == test_id).first()
    if not test:
        raise HTTPException(status_code=404, detail="Not found")
    # Test.questions relationship declares order_by="Question.order_index",
    # so the lazy-load already returns questions sorted by order_index.
    return [_question_out(q) for q in test.questions]

@router.post("/tests/{test_id}/questions", status_code=201)
def add_questions(
    test_id: int,
    payload: QuestionsBulk,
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
            detail="Cannot add questions to a test that already has attempts",
        )

    existing = _get_existing_question_count(db, test_id)
    start_index = _get_max_question_order(db, test_id) + 1
    try:
        total_added = _insert_questions(db, test_id, payload.questions, start_index)
        test.total_marks = (test.total_marks or 0.0) + total_added
        record_admin_audit(
            db,
            actor_user_id=current.id,
            action="question.added",
            target_type="test",
            target_id=test_id,
            details={"count": len(payload.questions)},
            request=request,
        )
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.exception("Failed to add questions for test %s", test_id)
        raise HTTPException(
            status_code=500, detail="Failed to add questions"
        ) from exc

    return {
        "message": f"Added {len(payload.questions)} questions",
        "total_in_test": existing + len(payload.questions),
    }

@router.patch("/tests/{test_id}/questions/{question_id}")
def update_question(
    test_id: int,
    question_id: int,
    payload: QuestionIn,
    background_tasks: BackgroundTasks,
    request: Request,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    test = db.query(Test).filter(Test.id == test_id).with_for_update().first()
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")

    q = (
        db.query(Question)
        .filter(Question.id == question_id, Question.test_id == test_id)
        .first()
    )
    if not q:
        raise HTTPException(status_code=404, detail="Not found")

    has_attempts = _test_has_attempts(db, test_id)
    if has_attempts:
        if _question_scoring_or_content_changed(q, payload):
            raise HTTPException(
                status_code=409,
                detail="Cannot modify scoring or content fields after a test has attempts",
            )
        q.subject = payload.subject
        q.topic = payload.topic
        stale_image_ids: list[str] = []
    else:
        stale_image_ids = _apply_question_payload(q, payload)

    try:
        db.flush()
        test.total_marks = _sum_test_marks(db, test_id)
        record_admin_audit(
            db,
            actor_user_id=current.id,
            action="question.updated",
            target_type="question",
            target_id=question_id,
            details={"test_id": test_id, "metadata_only": has_attempts},
            request=request,
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(q)
    if stale_image_ids:
        background_tasks.add_task(_safe_delete_images, stale_image_ids)
    return _question_out(q)

@router.post("/tests/{test_id}/questions/upload-file", status_code=201)
async def upload_questions_file(
    test_id: int,
    request: Request,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    await run_in_threadpool(_ensure_test_not_frozen_for_import, db, test_id)

    contents = await read_upload_bytes(
        file, max_size=MAX_IMPORT_FILE_BYTES, allowed_extensions=["json"]
    )
    raw_questions = await run_in_threadpool(_parse_json_bytes, contents)
    validated = await run_in_threadpool(_validate_raw_questions, raw_questions)
    client_ip = get_real_client_ip(request)[:45]
    imported_count, total_in_test = await run_in_threadpool(
        _persist_imported_questions,
        db,
        test_id,
        validated,
        actor_user_id=current.id,
        client_ip=client_ip,
    )

    return {
        "status": "success",
        "message": f"Imported {imported_count} question{'' if imported_count == 1 else 's'} from JSON file",
        "imported_count": imported_count,
        "total_in_test": total_in_test,
    }

@router.post("/questions/{question_id}/image")
async def upload_question_image(
    question_id: int,
    background_tasks: BackgroundTasks,
    request: Request,
    image: UploadFile = File(...),
    target: str = "question",
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    """Upload image for a question or option. target='question' or 'A'/'B'/'C'/'D'"""
    client_ip = get_real_client_ip(request)[:45]
    normalized_target = _normalize_image_target(target)
    q = await run_in_threadpool(
        lambda: db.query(Question).filter(Question.id == question_id).first()
    )
    if not q:
        raise HTTPException(status_code=404, detail="Question not found")
    test_id = q.test_id
    if await run_in_threadpool(_test_has_attempts, db, test_id):
        raise HTTPException(
            status_code=409,
            detail="Cannot modify question images after a test has attempts",
        )
    await run_in_threadpool(db.rollback)

    contents_bytes = await read_upload_bytes(
        image,
        max_size=MAX_IMAGE_FILE_BYTES,
        allowed_extensions=["jpg", "jpeg", "png", "webp", "gif"],
        allowed_content_types=[
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/gif",
        ],
    )

    result = await run_in_threadpool(
        upload_image, contents_bytes, folder="gate-prep/questions"
    )
    if not result.get("url"):
        raise HTTPException(
            status_code=500,
            detail=f"Image upload failed: {result.get('error', 'Unknown error')}",
        )

    def _persist_question_image() -> str | None:
        locked_test = (
            db.query(Test).filter(Test.id == test_id).with_for_update().first()
        )
        if not locked_test:
            raise HTTPException(status_code=404, detail="Test not found")
        if _test_has_attempts(db, test_id):
            raise HTTPException(
                status_code=409,
                detail="Cannot modify question images after a test has attempts",
            )
        locked_q = db.query(Question).filter(Question.id == question_id).first()
        if not locked_q:
            raise HTTPException(status_code=404, detail="Question not found")

        previous_public_id: str | None = None
        if normalized_target == "question":
            previous_public_id = locked_q.question_image_id
            locked_q.question_image_url = result["url"]
            locked_q.question_image_id = result["public_id"]
        else:
            imgs = dict(locked_q.option_images or {})
            previous_public_id = cloudinary_public_id_from_url(
                imgs.get(normalized_target)
            )
            imgs[normalized_target] = result["url"]
            locked_q.option_images = imgs
        record_admin_audit(
            db,
            actor_user_id=current.id,
            action="question.image_updated",
            target_type="question",
            target_id=question_id,
            details={"test_id": test_id, "target": normalized_target},
            client_ip=client_ip,
        )
        db.commit()
        return previous_public_id

    try:
        old_public_id = await run_in_threadpool(_persist_question_image)
    except Exception:
        await run_in_threadpool(db.rollback)
        await run_in_threadpool(_safe_delete_images, [result.get("public_id")])
        raise

    if old_public_id and old_public_id != result.get("public_id"):
        background_tasks.add_task(_safe_delete_images, [old_public_id])

    return {"url": result["url"], "target": normalized_target}

@router.delete("/questions/{question_id}/image")
def delete_question_image(
    question_id: int,
    background_tasks: BackgroundTasks,
    request: Request,
    target: str = "question",
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    normalized_target = _normalize_image_target(target)
    q = db.query(Question).filter(Question.id == question_id).first()
    if not q:
        raise HTTPException(status_code=404, detail="Not found")
    test = db.query(Test).filter(Test.id == q.test_id).with_for_update().first()
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")
    if _test_has_attempts(db, q.test_id):
        raise HTTPException(
            status_code=409,
            detail="Cannot modify question images after a test has attempts",
        )

    old_public_id: str | None = None
    if normalized_target == "question":
        old_public_id = q.question_image_id
        q.question_image_url = None
        q.question_image_id = None
    else:
        imgs = dict(q.option_images or {})
        old_image_url = imgs.pop(normalized_target, None)
        old_public_id = cloudinary_public_id_from_url(old_image_url)
        q.option_images = imgs

    try:
        record_admin_audit(
            db,
            actor_user_id=current.id,
            action="question.image_deleted",
            target_type="question",
            target_id=question_id,
            details={"test_id": q.test_id, "target": normalized_target},
            request=request,
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    if old_public_id:
        background_tasks.add_task(_safe_delete_images, [old_public_id])
    return {"message": "Image deleted"}

@router.delete("/tests/{test_id}/questions/{question_id}")
def delete_question(
    test_id: int,
    question_id: int,
    background_tasks: BackgroundTasks,
    request: Request,
    db: Session = Depends(get_db),
    current=Depends(require_admin),
):
    q = (
        db.query(Question)
        .filter(Question.id == question_id, Question.test_id == test_id)
        .first()
    )
    if not q:
        raise HTTPException(status_code=404, detail="Not found")

    has_answers = (
        db.query(UserAnswer.id)
        .filter(UserAnswer.question_id == question_id)
        .first()
        is not None
    )
    if has_answers:
        raise HTTPException(
            status_code=409,
            detail="Cannot delete a question that has been answered in an attempt",
        )

    test = db.query(Test).filter(Test.id == test_id).with_for_update().first()
    if not test:
        raise HTTPException(status_code=404, detail="Test not found")
    if _test_has_attempts(db, test_id):
        raise HTTPException(
            status_code=409,
            detail="Cannot delete questions from a test that already has attempts",
        )

    image_public_ids = _collect_question_image_public_ids(q)

    deleted_order = q.order_index
    db.delete(q)
    reverted_to_draft = False
    try:
        db.flush()
        db.query(Question).filter(
            Question.test_id == test_id,
            Question.order_index > deleted_order,
        ).update(
            {Question.order_index: Question.order_index - 1},
            synchronize_session=False,
        )
        test.total_marks = _sum_test_marks(db, test_id)
        remaining_count = (
            db.query(Question.id).filter(Question.test_id == test_id).count()
        )
        if remaining_count == 0 and test.is_published:
            test.is_published = False
            reverted_to_draft = True
        record_admin_audit(
            db,
            actor_user_id=current.id,
            action="question.deleted",
            target_type="question",
            target_id=question_id,
            details={"test_id": test_id, "reverted_to_draft": reverted_to_draft},
            request=request,
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Cannot delete a question that is referenced by an attempt",
        ) from exc

    if image_public_ids:
        background_tasks.add_task(_safe_delete_images, image_public_ids)
    return {"message": "Deleted", "reverted_to_draft": reverted_to_draft}
