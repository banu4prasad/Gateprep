import json
import math
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import require_admin
from app.api.routes.admin import router
from app.api.routes.admin.schemas import QuestionFileImport, QuestionIn
from app.core.database import Base, get_db
from app.models.models import Question, QuestionType, Test, User, UserRole

_VECTORS_PATH = (
    Path(__file__).resolve().parents[2]
    / "frontend"
    / "src"
    / "tests"
    / "fixtures"
    / "mcq_penalty_vectors.json"
)
with open(_VECTORS_PATH, encoding="utf-8") as _f:
    MCQ_PENALTY_VECTORS: list[dict[str, float]] = json.load(_f)


@pytest.fixture
def admin_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    db = session_factory()
    try:
        admin = User(
            email="admin@example.com", full_name="Admin", role=UserRole.admin
        )
        test = Test(title="Penalty validation", created_by=1, total_marks=0.0)
        db.add_all([admin, test])
        db.commit()
        db.refresh(admin)
        db.refresh(test)
        test_id = test.id
    finally:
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
    app.dependency_overrides[require_admin] = lambda: admin
    try:
        yield TestClient(app, raise_server_exceptions=False), session_factory, test_id
    finally:
        engine.dispose()


def _base_question(question_type: str = "mcq", **overrides) -> dict:
    payload: dict = {
        "question_type": question_type,
        "question_text": "Sample question",
        "options": [] if question_type == "nat" else ["A", "B", "C", "D"],
        "correct_answer": "42" if question_type == "nat" else ("A,C" if question_type == "msq" else "A"),
    }
    payload.update(overrides)
    return payload


def _seed_question(session_factory, test_id: int, **overrides) -> int:
    db = session_factory()
    try:
        q = Question(
            test_id=test_id,
            question_type=overrides.get("question_type", QuestionType.mcq),
            question_text=overrides.get("question_text", "Seed question"),
            options=overrides.get("options", ["A", "B", "C", "D"]),
            correct_answer=overrides.get("correct_answer", "A"),
            marks=overrides.get("marks", 1.0),
            negative_marks=overrides.get("negative_marks", 0.0),
            order_index=overrides.get("order_index", 0),
        )
        db.add(q)
        db.commit()
        db.refresh(q)
        return q.id
    finally:
        db.close()


def _submit_via_route(
    client: TestClient,
    session_factory,
    test_id: int,
    route_kind: str,
    payload: dict,
):
    raw_json = json.dumps
    if route_kind == "post":
        return client.post(
            f"/admin/tests/{test_id}/questions",
            content=raw_json({"questions": [payload]}),
            headers={"Content-Type": "application/json"},
        )
    if route_kind == "patch":
        q_id = _seed_question(session_factory, test_id)
        return client.patch(
            f"/admin/tests/{test_id}/questions/{q_id}",
            content=raw_json(payload),
            headers={"Content-Type": "application/json"},
        )
    if route_kind == "upload":
        return client.post(
            f"/admin/tests/{test_id}/questions/upload-file",
            files={
                "file": (
                    "questions.json",
                    raw_json({"questions": [payload]}),
                    "application/json",
                )
            },
        )
    raise ValueError(f"Unknown route_kind: {route_kind}")


def _latest_question(session_factory, test_id: int) -> Question:
    db = session_factory()
    try:
        return (
            db.query(Question)
            .filter(Question.test_id == test_id)
            .order_by(Question.id.desc())
            .first()
        )
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Characterization tests (PASS on main)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
@pytest.mark.parametrize("question_type", ["msq", "nat"])
def test_msq_and_nat_force_negative_marks_to_zero(
    admin_client, route_kind: str, question_type: str
):
    client, session_factory, test_id = admin_client
    payload = _base_question(question_type, marks=2.0, negative_marks=0.99)
    resp = _submit_via_route(client, session_factory, test_id, route_kind, payload)
    assert resp.status_code in (200, 201), resp.text
    stored = _latest_question(session_factory, test_id)
    assert stored.negative_marks == 0.0


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
@pytest.mark.parametrize("marks,negative_marks", [(1.0, 0.33), (1.0, 0.0), (2.0, 0.0)])
def test_mcq_accepted_penalties_including_zero(
    admin_client, route_kind: str, marks: float, negative_marks: float
):
    client, session_factory, test_id = admin_client
    payload = _base_question("mcq", marks=marks, negative_marks=negative_marks)
    resp = _submit_via_route(client, session_factory, test_id, route_kind, payload)
    assert resp.status_code in (200, 201), resp.text
    stored = _latest_question(session_factory, test_id)
    assert stored.negative_marks == negative_marks


def test_characterization_two_mark_mcq_omitted_penalty_on_main(admin_client):
    """Updated in C2: omitted negative_marks now derives 0.67 for 2-mark MCQ."""
    client, session_factory, test_id = admin_client
    omitted = _base_question("mcq", marks=2.0)

    assert QuestionIn(**omitted).negative_marks == 0.67
    assert QuestionFileImport(**omitted).negative_marks == 0.67

    post_resp = client.post(
        f"/admin/tests/{test_id}/questions", json={"questions": [omitted]}
    )
    assert post_resp.status_code == 201
    assert _latest_question(session_factory, test_id).negative_marks == 0.67

    upload_resp = client.post(
        f"/admin/tests/{test_id}/questions/upload-file",
        files={"file": ("q.json", json.dumps({"questions": [omitted]}), "application/json")},
    )
    assert upload_resp.status_code == 201
    assert _latest_question(session_factory, test_id).negative_marks == 0.67


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
def test_non_finite_marks_behavior(admin_client, route_kind: str):
    """Updated in C2: non-finite marks rejected before any DB write (upload=422; FastAPI RequestValidationError 500s serializing raw inf in err['input'] on post/patch)."""
    client, session_factory, test_id = admin_client
    with pytest.raises(ValidationError, match="finite"):
        QuestionIn(**_base_question("mcq", marks=float("inf"), negative_marks=0.33))

    payload = _base_question("mcq", marks=float("inf"), negative_marks=0.33)
    resp = _submit_via_route(client, session_factory, test_id, route_kind, payload)
    expected_status = 422 if route_kind == "upload" else 500
    assert resp.status_code == expected_status, resp.text
    latest = _latest_question(session_factory, test_id)
    if route_kind == "patch":
        assert latest is not None and latest.marks == 1.0
    else:
        assert latest is None


def test_patch_omitting_penalty_overwrites_existing_question_penalty(admin_client):
    """PATCH uses full-replacement QuestionIn: omitting negative_marks overwrites existing 0.0."""
    client, session_factory, test_id = admin_client
    q_id = _seed_question(session_factory, test_id, marks=1.0, negative_marks=0.0)
    resp = client.patch(
        f"/admin/tests/{test_id}/questions/{q_id}",
        json=_base_question("mcq", marks=1.0),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["negative_marks"] == 0.33
    assert _latest_question(session_factory, test_id).negative_marks == 0.33


# ---------------------------------------------------------------------------
# Regression tests (fixed in C2)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
def test_omitted_negative_marks_defaults_to_round_marks_over_3(
    admin_client, route_kind: str
):
    client, session_factory, test_id = admin_client

    for marks, expected in ((1.0, 0.33), (2.0, 0.67)):
        resp = _submit_via_route(
            client, session_factory, test_id, route_kind, _base_question("mcq", marks=marks)
        )
        assert resp.status_code in (200, 201), resp.text
        assert _latest_question(session_factory, test_id).negative_marks == expected


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
def test_shared_mcq_penalty_rounding_vectors(admin_client, route_kind: str):
    client, session_factory, test_id = admin_client

    for vector in MCQ_PENALTY_VECTORS:
        marks = vector["marks"]
        expected = vector["expected_penalty"]

        resp_omitted = _submit_via_route(
            client, session_factory, test_id, route_kind, _base_question("mcq", marks=marks)
        )
        assert resp_omitted.status_code in (200, 201), resp_omitted.text
        assert _latest_question(session_factory, test_id).negative_marks == expected

        resp_explicit = _submit_via_route(
            client,
            session_factory,
            test_id,
            route_kind,
            _base_question("mcq", marks=marks, negative_marks=expected),
        )
        assert resp_explicit.status_code in (200, 201), resp_explicit.text
        assert _latest_question(session_factory, test_id).negative_marks == expected


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
@pytest.mark.parametrize(
    "marks,bad_penalty,expected_msg",
    [
        (2.0, 0.33, "negative_marks for a 2-mark MCQ must be 0 or 0.67 (got 0.33)"),
        (1.0, 0.23, "negative_marks for a 1-mark MCQ must be 0 or 0.33 (got 0.23)"),
        (2.0, 0.66, "negative_marks for a 2-mark MCQ must be 0 or 0.67 (got 0.66)"),
    ],
)
def test_invalid_mcq_penalty_rejected_with_clear_message(
    admin_client, route_kind: str, marks: float, bad_penalty: float, expected_msg: str
):
    client, session_factory, test_id = admin_client
    resp = _submit_via_route(
        client,
        session_factory,
        test_id,
        route_kind,
        _base_question("mcq", marks=marks, negative_marks=bad_penalty),
    )
    assert resp.status_code == 422
    assert expected_msg in json.dumps(resp.json())


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
def test_mcq_penalty_quantized_to_two_decimals_before_storage(
    admin_client, route_kind: str
):
    client, session_factory, test_id = admin_client
    resp = _submit_via_route(
        client,
        session_factory,
        test_id,
        route_kind,
        _base_question("mcq", marks=1.0, negative_marks=0.3333),
    )
    assert resp.status_code in (200, 201), resp.text
    assert _latest_question(session_factory, test_id).negative_marks == 0.33


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
def test_explicit_null_negative_marks_accepted_as_omitted(
    admin_client, route_kind: str
):
    client, session_factory, test_id = admin_client
    resp = _submit_via_route(
        client,
        session_factory,
        test_id,
        route_kind,
        _base_question("mcq", marks=2.0, negative_marks=None),
    )
    assert resp.status_code in (200, 201), resp.text
    assert _latest_question(session_factory, test_id).negative_marks == 0.67

    with pytest.raises(ValidationError):
        QuestionFileImport(**_base_question("mcq", marks=None))


@pytest.mark.parametrize("route_kind", ["post", "patch", "upload"])
def test_non_finite_marks_and_penalty_rejected(admin_client, route_kind: str):
    client, session_factory, test_id = admin_client
    for bad_fields in (
        {"marks": float("inf"), "negative_marks": 0.33},
        {"marks": 1.0, "negative_marks": float("inf")},
        {"marks": float("nan"), "negative_marks": 0.33},
        {"marks": 1.0, "negative_marks": float("nan")},
        {"marks": 1e30, "negative_marks": 0.0},
    ):
        for schema_cls in (QuestionIn, QuestionFileImport):
            with pytest.raises(ValidationError):
                schema_cls(**_base_question("mcq", **bad_fields))

        resp = _submit_via_route(
            client,
            session_factory,
            test_id,
            route_kind,
            _base_question("mcq", **bad_fields),
        )
        # upload-file omits Pydantic err['input'], returning 422 for all cases;
        # FastAPI POST/PATCH return 422 for finite Decimal overflow (1e30), while
        # raw inf/nan trigger FastAPI's JSONResponse allow_nan=False 500 on err['input']
        # without touching the database.
        has_non_finite = any(not math.isfinite(v) for v in bad_fields.values())
        expected_status = (
            500 if has_non_finite and route_kind in ("post", "patch") else 422
        )
        assert resp.status_code == expected_status

    db = session_factory()
    try:
        expected_rows = 5 if route_kind == "patch" else 0
        rows = db.query(Question).filter(Question.test_id == test_id).all()
        assert len(rows) == expected_rows
        assert all(math.isfinite(r.marks) and r.marks == 1.0 for r in rows)
    finally:
        db.close()


def test_bulk_and_file_import_errors_identify_offending_question(admin_client):
    client, session_factory, test_id = admin_client
    batch = [
        _base_question("mcq", question_text="Valid 1", marks=1.0),
        _base_question("mcq", question_text="Bad 2", marks=2.0, negative_marks=0.33),
    ]

    upload_resp = client.post(
        f"/admin/tests/{test_id}/questions/upload-file",
        files={"file": ("batch.json", json.dumps({"questions": batch}), "application/json")},
    )
    assert upload_resp.status_code == 422
    errors = upload_resp.json()["detail"]["errors"]
    assert len(errors) == 1
    assert errors[0]["question_index"] == 2
    assert errors[0]["field"] == "question"
    assert "negative_marks for a 2-mark MCQ must be 0 or 0.67 (got 0.33)" in errors[0]["message"]

    post_resp = client.post(
        f"/admin/tests/{test_id}/questions", json={"questions": batch}
    )
    assert post_resp.status_code == 422
    detail = post_resp.json()["detail"]
    assert detail[0]["loc"] == ["body", "questions", 1]
    assert "negative_marks for a 2-mark MCQ must be 0 or 0.67 (got 0.33)" in detail[0]["msg"]

    db = session_factory()
    try:
        assert db.query(Question).filter(Question.test_id == test_id).count() == 0
    finally:
        db.close()
