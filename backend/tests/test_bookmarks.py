from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import require_aspirant
from app.api.routes.bookmarks import (
    MAX_BOOKMARK_NOTE_LENGTH,
    _fetch_user_bookmarks,
    _format_bookmark,
    router as bookmarks_router,
)
from app.core.database import Base, get_db
from app.models.models import (
    Bookmark,
    Question,
    Test,
    TestAttempt,
    TestStatus,
    User,
    UserRole,
)


def _make_bookmark_test_app():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    db = session_factory()
    user = User(email="asp@example.com", full_name="Aspirant", role=UserRole.aspirant)
    test = Test(title="GATE Practice Test", is_published=True)
    question = Question(
        test=test,
        question_text="What is 2 + 2?",
        question_image_url="https://res.cloudinary.com/demo/image/upload/v1/q1.png",
        options=["2", "3", "4", "5"],
        option_images={"A": "https://res.cloudinary.com/demo/image/upload/v1/a.png"},
        correct_answer="C",
        marks=2.0,
        subject="Math",
    )
    db.add_all([user, test, question])
    db.commit()
    db.refresh(user)
    db.refresh(test)
    db.refresh(question)
    ids = {"user_id": user.id, "test_id": test.id, "question_id": question.id}
    db.close()

    app = FastAPI()
    app.include_router(bookmarks_router)

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    class _CurrentUser:
        id = ids["user_id"]

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_aspirant] = lambda: _CurrentUser()
    return TestClient(app), session_factory, engine, ids


def test_fetch_user_bookmarks_eager_loads_question_and_test():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()

    test = Test(title="GATE Practice Test", is_published=True)
    question = Question(
        test=test,
        question_text="What is 2 + 2?",
        correct_answer="4",
        options=["2", "3", "4", "5"],
    )
    session.add(
        Bookmark(user_id=1, question=question, note="Review this")
    )
    session.commit()

    statement_count = 0

    def count_statements(*_):
        nonlocal statement_count
        statement_count += 1

    event.listen(engine, "before_cursor_execute", count_statements)
    try:
        bookmarks = _fetch_user_bookmarks(session, 1)
        formatted = [_format_bookmark(bookmark) for bookmark in bookmarks]
    finally:
        event.remove(engine, "before_cursor_execute", count_statements)
        session.close()

    assert statement_count == 1
    assert formatted[0].test_title == "GATE Practice Test"
    assert formatted[0].content_redacted is False


def test_bookmark_blocked_for_unstarted_test_and_allows_removing_legacy():
    client, session_factory, engine, ids = _make_bookmark_test_app()
    try:
        resp = client.post(f"/bookmarks/{ids['question_id']}/toggle", json={"note": "x"})
        assert resp.status_code == 403

        db = session_factory()
        try:
            assert db.query(Bookmark).count() == 0
            db.add(
                Bookmark(
                    user_id=ids["user_id"],
                    question_id=ids["question_id"],
                    note="legacy",
                )
            )
            db.commit()
        finally:
            db.close()

        read = client.get("/bookmarks")
        assert read.status_code == 200
        item = read.json()[0]
        assert item["content_redacted"] is True
        assert item["question_text"] == ""
        assert item["options"] == []
        assert item["question_image_url"] is None
        assert item["option_images"] is None
        assert item["correct_answer"] is None

        remove = client.post(f"/bookmarks/{ids['question_id']}/toggle")
        assert remove.status_code == 200
        assert remove.json()["bookmarked"] is False
    finally:
        engine.dispose()


def test_bookmark_active_attempt_redacted_submitted_visible_reattempt_hides_key():
    client, session_factory, engine, ids = _make_bookmark_test_app()
    try:
        db = session_factory()
        try:
            attempt = TestAttempt(
                user_id=ids["user_id"],
                test_id=ids["test_id"],
                status=TestStatus.in_progress,
            )
            db.add(attempt)
            db.commit()
            db.refresh(attempt)
            attempt_id = attempt.id
        finally:
            db.close()

        create = client.post(
            f"/bookmarks/{ids['question_id']}/toggle", json={"note": "Check later"}
        )
        assert create.status_code == 200
        assert create.json()["bookmarked"] is True

        # Active first attempt: question content and answer key redacted.
        active = client.get("/bookmarks").json()[0]
        assert active["content_redacted"] is True
        assert active["question_text"] == ""
        assert active["options"] == []
        assert active["question_image_url"] is None
        assert active["option_images"] is None
        assert active["correct_answer"] is None
        assert active["note"] == "Check later"
        assert active["test_title"] == "GATE Practice Test"

        # Submitted attempt: full question content and answer key visible.
        db = session_factory()
        try:
            stored = db.get(TestAttempt, attempt_id)
            stored.status = TestStatus.submitted
            db.commit()
        finally:
            db.close()

        submitted = client.get("/bookmarks").json()[0]
        assert submitted["content_redacted"] is False
        assert submitted["question_text"] == "What is 2 + 2?"
        assert submitted["options"] == ["2", "3", "4", "5"]
        assert submitted["question_image_url"] is not None
        assert submitted["option_images"] is not None
        assert submitted["correct_answer"] == "C"

        # Practice reattempt (both submitted + in_progress exist):
        # question content stays visible, correct_answer stays hidden.
        db = session_factory()
        try:
            db.add(
                TestAttempt(
                    user_id=ids["user_id"],
                    test_id=ids["test_id"],
                    status=TestStatus.in_progress,
                )
            )
            db.commit()
        finally:
            db.close()

        reattempt = client.get("/bookmarks").json()[0]
        assert reattempt["content_redacted"] is False
        assert reattempt["question_text"] == "What is 2 + 2?"
        assert reattempt["options"] == ["2", "3", "4", "5"]
        assert reattempt["question_image_url"] is not None
        assert reattempt["option_images"] is not None
        assert reattempt["correct_answer"] is None
    finally:
        engine.dispose()


def test_bookmark_note_length_cap():
    client, session_factory, engine, ids = _make_bookmark_test_app()
    try:
        db = session_factory()
        try:
            db.add(
                TestAttempt(
                    user_id=ids["user_id"],
                    test_id=ids["test_id"],
                    status=TestStatus.submitted,
                )
            )
            db.commit()
        finally:
            db.close()

        too_long = "a" * (MAX_BOOKMARK_NOTE_LENGTH + 1)
        exact = "a" * MAX_BOOKMARK_NOTE_LENGTH

        assert (
            client.post(
                f"/bookmarks/{ids['question_id']}/toggle", json={"note": too_long}
            ).status_code
            == 422
        )
        assert (
            client.post(
                f"/bookmarks/{ids['question_id']}/toggle", json={"note": exact}
            ).status_code
            == 200
        )
        assert (
            client.patch(
                f"/bookmarks/{ids['question_id']}/note", json={"note": too_long}
            ).status_code
            == 422
        )
        assert (
            client.patch(
                f"/bookmarks/{ids['question_id']}/note", json={"note": exact}
            ).status_code
            == 200
        )
    finally:
        engine.dispose()
