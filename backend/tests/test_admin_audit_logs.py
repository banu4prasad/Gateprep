"""Tests for atomic admin audit logging and rollback behavior."""

from base64 import b64decode
import io
import json

import pytest

from app.api.routes.admin import questions as admin_questions
from app.models.models import AdminAuditLog, Question, UserRole

from .auth_fixtures import ADMIN_PW, auth_cookie, client, db_session, make_user

__all__ = ["client", "db_session"]

_VALID_PNG = b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/"
    "w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg=="
)


def test_admin_mutations_write_audit_logs_atomically(client, db_session, monkeypatch):
    admin = make_user(db_session, email="admin-audit@test.com", password=ADMIN_PW, role=UserRole.admin)
    student = make_user(db_session, email="student-audit@test.com", role=UserRole.user)
    cookies = auth_cookie(admin, db_session)

    assert client.patch(f"/admin/users/{student.id}/role", json={"role": "aspirant"}, cookies=cookies).status_code == 200
    assert client.patch(f"/admin/users/{student.id}/status", json={"is_active": False}, cookies=cookies).status_code == 200

    test_resp = client.post(
        "/admin/tests",
        json={"title": "Audit Test", "duration_minutes": 30},
        cookies=cookies,
    )
    assert test_resp.status_code == 201
    test_id = test_resp.json()["id"]

    assert client.patch(f"/admin/tests/{test_id}", json={"title": "Audit Test v2"}, cookies=cookies).status_code == 200

    q_resp = client.post(
        f"/admin/tests/{test_id}/questions",
        json={
            "questions": [
                {
                    "question_type": "mcq",
                    "question_text": "What is 2+2?",
                    "options": ["3", "4", "5", "6"],
                    "correct_answer": "B",
                    "marks": 1,
                    "negative_marks": 0.33,
                }
            ]
        },
        cookies=cookies,
    )
    assert q_resp.status_code == 201
    q_id = db_session.query(Question).filter_by(test_id=test_id).one().id

    assert client.patch(
        f"/admin/tests/{test_id}/questions/{q_id}",
        json={
            "question_type": "mcq",
            "question_text": "What is 3+3?",
            "options": ["3", "6", "5", "7"],
            "correct_answer": "B",
            "marks": 1,
            "negative_marks": 0.33,
        },
        cookies=cookies,
    ).status_code == 200

    import_payload = json.dumps(
        {
            "questions": [
                {
                    "question_type": "nat",
                    "question_text": "Enter 7",
                    "correct_answer": "7",
                    "marks": 1,
                    "negative_marks": 0,
                }
            ]
        }
    ).encode("utf-8")
    assert (
        client.post(
            f"/admin/tests/{test_id}/questions/upload-file",
            files={"file": ("questions.json", io.BytesIO(import_payload), "application/json")},
            cookies=cookies,
        ).status_code
        == 201
    )

    monkeypatch.setattr(
        admin_questions,
        "upload_image",
        lambda *_args, **_kwargs: {
            "url": "https://res.cloudinary.com/demo/image/upload/v1/q.png",
            "secure_url": "https://res.cloudinary.com/demo/image/upload/v1/q.png",
            "public_id": "demo/q",
        },
    )
    monkeypatch.setattr(admin_questions, "delete_image", lambda _pid: True)
    assert (
        client.post(
            f"/admin/questions/{q_id}/image",
            params={"target": "question"},
            files={"image": ("img.png", io.BytesIO(_VALID_PNG), "image/png")},
            cookies=cookies,
        ).status_code
        == 200
    )
    assert (
        client.delete(
            f"/admin/questions/{q_id}/image",
            params={"target": "question"},
            cookies=cookies,
        ).status_code
        == 200
    )
    assert client.delete(f"/admin/tests/{test_id}/questions/{q_id}", cookies=cookies).status_code == 200
    assert client.delete(f"/admin/tests/{test_id}", cookies=cookies).status_code == 200

    actions = {row.action for row in db_session.query(AdminAuditLog).all()}
    assert {
        "user.role_updated",
        "user.status_updated",
        "test.created",
        "test.updated",
        "test.deleted",
        "question.added",
        "question.imported",
        "question.updated",
        "question.image_updated",
        "question.image_deleted",
        "question.deleted",
    }.issubset(actions)


def test_audit_log_rolls_back_when_mutation_commit_fails(client, db_session, monkeypatch):
    admin = make_user(db_session, email="admin-rollback@test.com", role=UserRole.admin)
    student = make_user(db_session, email="student-rollback@test.com", role=UserRole.user)
    cookies = auth_cookie(admin, db_session)

    original_commit = db_session.commit
    fail_once = {"triggered": False}

    def failing_commit():
        if not fail_once["triggered"]:
            fail_once["triggered"] = True
            raise RuntimeError("boom")
        return original_commit()

    monkeypatch.setattr(db_session, "commit", failing_commit)
    with pytest.raises(RuntimeError, match="boom"):
        client.patch(
            f"/admin/users/{student.id}/role",
            json={"role": "aspirant"},
            cookies=cookies,
        )
    db_session.rollback()
    monkeypatch.setattr(db_session, "commit", original_commit)
    assert db_session.query(AdminAuditLog).count() == 0
