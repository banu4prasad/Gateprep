import json
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import require_admin
from app.api.routes.admin import questions as admin_questions
from app.api.routes.admin import router
from app.api.routes.admin.schemas import MAX_BULK_QUESTIONS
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
    admin = User(email="admin@example.com", full_name="Admin", role=UserRole.admin)
    student = User(
        email="student@example.com", full_name="Student", role=UserRole.aspirant
    )
    test = Test(title="Frozen Test", duration_minutes=60, total_marks=1.0, is_published=True)
    db.add_all([admin, student, test])
    db.commit()
    db.refresh(admin)
    db.refresh(student)
    db.refresh(test)
    question = Question(
        test_id=test.id,
        question_type=QuestionType.mcq,
        question_text="Original question",
        options=["A", "B", "C", "D"],
        correct_answer="A",
        marks=1.0,
        negative_marks=0.33,
        order_index=0,
        subject="CS",
        topic="OS",
    )
    db.add(question)
    db.commit()
    db.refresh(question)
    ids = {"test_id": test.id, "question_id": question.id, "student_id": student.id}
    admin_id = admin.id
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
    app.dependency_overrides[require_admin] = lambda: SimpleNamespace(id=admin_id)
    try:
        yield TestClient(app), session_factory, ids
    finally:
        engine.dispose()


def _base_question(**overrides):
    data = {
        "question_type": "mcq",
        "question_text": "Original question",
        "options": ["A", "B", "C", "D"],
        "correct_answer": "A",
        "marks": 1.0,
        "negative_marks": 0.33,
        "subject": "CS",
        "topic": "OS",
    }
    data.update(overrides)
    return data


def _add_attempt(session_factory, ids, *, unpublish=False):
    db = session_factory()
    try:
        if unpublish:
            test = db.get(Test, ids["test_id"])
            test.is_published = False
        db.add(
            TestAttempt(
                user_id=ids["student_id"],
                test_id=ids["test_id"],
                status=TestStatus.in_progress,
            )
        )
        db.commit()
    finally:
        db.close()


def test_question_edits_allowed_before_attempt(ctx):
    client, _, ids = ctx

    resp = client.patch(
        f"/admin/tests/{ids['test_id']}/questions/{ids['question_id']}",
        json=_base_question(question_text="Edited before attempt", marks=2.0, negative_marks=0.67),
    )
    assert resp.status_code == 200
    assert resp.json()["question_text"] == "Edited before attempt"


@pytest.mark.parametrize(
    "override",
    [
        {"question_text": "Changed text"},
        {"options": ["A", "B", "C", "E"]},
        {"correct_answer": "B"},
        {"marks": 2.0, "negative_marks": 0.67},
        {"negative_marks": 0.0},
        {"question_type": "msq", "correct_answer": "A,B", "negative_marks": 0.0},
    ],
)
def test_question_scoring_and_content_edits_blocked_after_attempt(ctx, override):
    client, session_factory, ids = ctx
    _add_attempt(session_factory, ids)

    resp = client.patch(
        f"/admin/tests/{ids['test_id']}/questions/{ids['question_id']}",
        json=_base_question(**override),
    )
    assert resp.status_code == 409


def test_question_metadata_only_edit_allowed_after_attempt(ctx):
    client, session_factory, ids = ctx
    _add_attempt(session_factory, ids, unpublish=True)

    resp = client.patch(
        f"/admin/tests/{ids['test_id']}/questions/{ids['question_id']}",
        json=_base_question(subject="Algorithms", topic="Graphs"),
    )
    assert resp.status_code == 200
    assert resp.json()["subject"] == "Algorithms"
    assert resp.json()["topic"] == "Graphs"


def test_add_import_delete_and_image_mutations_blocked_after_attempt(ctx):
    client, session_factory, ids = ctx
    _add_attempt(session_factory, ids)

    add_resp = client.post(
        f"/admin/tests/{ids['test_id']}/questions",
        json={"questions": [_base_question(question_text="Extra Q")]},
    )
    assert add_resp.status_code == 409

    upload_resp = client.post(
        f"/admin/tests/{ids['test_id']}/questions/upload-file",
        files={
            "file": (
                "questions.json",
                json.dumps([_base_question(question_text="Imported Q")]),
                "application/json",
            )
        },
    )
    assert upload_resp.status_code == 409

    # Unanswered question on an attempted test must also return 409.
    delete_resp = client.delete(
        f"/admin/tests/{ids['test_id']}/questions/{ids['question_id']}"
    )
    assert delete_resp.status_code == 409

    png_bytes = b"\x89PNG\r\n\x1a\n" + b"0" * 16
    with patch.object(admin_questions, "upload_image") as mock_upload:
        img_upload = client.post(
            f"/admin/questions/{ids['question_id']}/image?target=question",
            files={"image": ("diagram.png", png_bytes, "image/png")},
        )
    assert img_upload.status_code == 409
    mock_upload.assert_not_called()

    img_delete = client.delete(
        f"/admin/questions/{ids['question_id']}/image?target=question"
    )
    assert img_delete.status_code == 409


def test_admin_bulk_and_import_size_limits(ctx):
    client, _, ids = ctx

    too_many_bulk = [
        _base_question(question_text=f"Q{i}") for i in range(MAX_BULK_QUESTIONS + 1)
    ]
    bulk_resp = client.post(
        f"/admin/tests/{ids['test_id']}/questions", json={"questions": too_many_bulk}
    )
    assert bulk_resp.status_code == 422

    too_many_import = [
        _base_question(question_text=f"Q{i}")
        for i in range(admin_questions.MAX_IMPORT_QUESTIONS + 1)
    ]
    import_count_resp = client.post(
        f"/admin/tests/{ids['test_id']}/questions/upload-file",
        files={
            "file": (
                "many.json",
                json.dumps(too_many_import),
                "application/json",
            )
        },
    )
    assert import_count_resp.status_code == 422

    oversized_bytes = b" " * (admin_questions.MAX_IMPORT_FILE_BYTES + 1)
    import_size_resp = client.post(
        f"/admin/tests/{ids['test_id']}/questions/upload-file",
        files={
            "file": ("huge.json", oversized_bytes, "application/json"),
        },
    )
    assert import_size_resp.status_code == 413

    oversized_image = b"\x89PNG\r\n\x1a\n" + b"0" * admin_questions.MAX_IMAGE_FILE_BYTES
    image_size_resp = client.post(
        f"/admin/questions/{ids['question_id']}/image?target=question",
        files={"image": ("huge.png", oversized_image, "image/png")},
    )
    assert image_size_resp.status_code == 413
