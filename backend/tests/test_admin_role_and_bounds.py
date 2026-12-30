"""Tests for admin role enum validation and request payload field bounds."""

from app.models.models import UserRole

from .auth_fixtures import auth_cookie, client, db_session, make_user

__all__ = ["client", "db_session"]


def test_role_update_rejects_invalid_enum_with_422(client, db_session):
    admin = make_user(db_session, email="admin-enum@test.com", role=UserRole.admin)
    student = make_user(db_session, email="student-enum@test.com", role=UserRole.user)
    cookies = auth_cookie(admin, db_session)

    resp = client.patch(
        f"/admin/users/{student.id}/role",
        json={"role": "superadmin"},
        cookies=cookies,
    )
    assert resp.status_code == 422


def test_admin_schemas_reject_unbounded_fields_with_422(client, db_session):
    admin = make_user(db_session, email="admin-bounds@test.com", role=UserRole.admin)
    cookies = auth_cookie(admin, db_session)

    assert (
        client.post(
            "/admin/tests",
            json={"title": "x" * 501, "duration_minutes": 30},
            cookies=cookies,
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/admin/tests",
            json={"title": "Too Long", "duration_minutes": 361},
            cookies=cookies,
        ).status_code
        == 422
    )
    created = client.post(
        "/admin/tests",
        json={"title": "Valid Bounds Test", "duration_minutes": 30},
        cookies=cookies,
    )
    assert created.status_code == 201
    test_id = created.json()["id"]

    assert (
        client.post(
            f"/admin/tests/{test_id}/questions",
            json={
                "questions": [
                    {
                        "question_type": "mcq",
                        "question_text": "q" * 20001,
                        "options": ["a", "b"],
                        "correct_answer": "A",
                        "marks": 1,
                        "negative_marks": 0,
                    }
                ]
            },
            cookies=cookies,
        ).status_code
        == 422
    )
