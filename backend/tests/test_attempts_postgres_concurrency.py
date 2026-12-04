import os
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.api.routes.tests import attempts as attempts_module
from app.api.routes.tests.attempts import (
    SUBMISSION_GRACE_PERIOD,
    _attempt_deadline,
    save_answers,
    start_test,
    submit_test,
    update_violations,
)
from app.api.routes.tests.schemas import AnswerSubmit, BulkAnswerSubmit, ViolationUpdate
from app.core.database import Base
from app.models.models import (
    Question,
    QuestionType,
    Test,
    TestAttempt,
    TestStatus,
    User,
    UserAnswer,
    UserRole,
)


def _is_tmp_socket_path(value: object) -> bool:
    if not isinstance(value, str) or not value:
        return False
    if ".." in Path(value).parts:
        return False
    return value == "/tmp" or value.startswith("/tmp/")


def validate_test_postgres_url(raw_url: str) -> URL:
    """Parse and enforce safety bounds on TEST_POSTGRES_URL before connecting."""
    if not raw_url:
        raise ValueError("TEST_POSTGRES_URL is empty")

    url = make_url(raw_url)
    if url.drivername in {"postgresql", "postgres"}:
        url = url.set(drivername="postgresql+psycopg2")
    elif not url.drivername.startswith("postgresql"):
        raise ValueError(
            f"Refusing non-PostgreSQL TEST_POSTGRES_URL driver: {url.drivername!r}"
        )

    db_name = (url.database or "").lstrip("/")
    if not db_name.startswith("gp_test"):
        raise ValueError(
            f"Refusing TEST_POSTGRES_URL database {db_name!r}: must start with 'gp_test'"
        )

    socket_host = url.query.get("host")
    if socket_host is not None:
        if url.host:
            raise ValueError(
                f"Refusing ambiguous TEST_POSTGRES_URL with both host={url.host!r} and socket host={socket_host!r}"
            )
        if not _is_tmp_socket_path(socket_host):
            raise ValueError(
                f"Refusing TEST_POSTGRES_URL unix socket {socket_host!r}: must be under /tmp"
            )
    elif url.host not in {"localhost", "127.0.0.1"} and not _is_tmp_socket_path(url.host):
        raise ValueError(
            f"Refusing TEST_POSTGRES_URL host {url.host!r}: must be localhost, 127.0.0.1, or /tmp socket"
        )

    return url


@pytest.mark.parametrize(
    "valid_url",
    [
        "postgresql://postgres@localhost:5544/gp_test",
        "postgresql+psycopg2://user:pass@127.0.0.1:5432/gp_test_ci",
        "postgresql:///gp_test?host=/tmp",
        "postgresql:///gp_test_1?host=/tmp/pgsock",
    ],
)
def test_validate_test_postgres_url_accepts_safe_local_targets(valid_url):
    parsed = validate_test_postgres_url(valid_url)
    assert parsed.drivername.startswith("postgresql")


@pytest.mark.parametrize(
    "unsafe_url",
    [
        "sqlite:///./gp_test.db",
        "postgresql://user:pass@db.example.com:5432/gp_test",
        "postgresql://user:pass@10.0.0.5:5432/gp_test",
        "postgresql://user:pass@localhost:5432/gateprep",
        "postgresql://user:pass@127.0.0.1:5432/postgres",
        "postgresql:///gp_test?host=/var/run/postgresql",
        "postgresql:///gp_test?host=/tmp/../etc",
        "postgresql://localhost/gp_test?host=/tmp",
    ],
)
def test_validate_test_postgres_url_refuses_unsafe_targets(unsafe_url):
    with pytest.raises(ValueError):
        validate_test_postgres_url(unsafe_url)


@pytest.fixture
def pg_db():
    raw_url = os.getenv("TEST_POSTGRES_URL", "").strip()
    if not raw_url:
        pytest.skip("TEST_POSTGRES_URL is not set")

    safe_url = validate_test_postgres_url(raw_url)
    engine = create_engine(safe_url, pool_size=16, max_overflow=16)
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    seed = SessionLocal()
    try:
        user = User(
            email="pg-race@test.com",
            full_name="PG Race Student",
            role=UserRole.aspirant,
            is_active=True,
        )
        seed.add(user)
        seed.commit()
        seed.refresh(user)

        test = Test(
            title="PG Concurrency Test",
            duration_minutes=60,
            total_marks=1.0,
            is_published=True,
            created_by=user.id,
        )
        seed.add(test)
        seed.commit()
        seed.refresh(test)

        question = Question(
            test_id=test.id,
            question_type=QuestionType.mcq,
            question_text="Q1?",
            options=["A", "B", "C", "D"],
            correct_answer="B",
            marks=1.0,
            negative_marks=0.33,
            order_index=0,
        )
        seed.add(question)
        seed.commit()
        seed.refresh(question)

        yield SessionLocal, user.id, test.id, question.id
    finally:
        seed.close()
        Base.metadata.drop_all(engine)
        engine.dispose()


@pytest.mark.skipif(
    not os.getenv("TEST_POSTGRES_URL"),
    reason="Requires TEST_POSTGRES_URL pointing to a local gp_test* PostgreSQL DB",
)
def test_postgres_concurrent_save_answers_and_submit_serialize(pg_db, monkeypatch):
    SessionLocal, user_id, test_id, question_id = pg_db

    # 1. N concurrent save_answers calls for the same attempt and question.
    with SessionLocal() as s:
        attempt = TestAttempt(
            user_id=user_id,
            test_id=test_id,
            status=TestStatus.in_progress,
            started_at=datetime.now(timezone.utc),
        )
        s.add(attempt)
        s.commit()
        s.refresh(attempt)
        attempt_id = attempt.id

    num_threads = 8
    barrier = threading.Barrier(num_threads)
    results: list[tuple[str, object]] = []
    results_lock = threading.Lock()

    def _run_save(idx: int) -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            payload = BulkAnswerSubmit(
                answers=[
                    AnswerSubmit(
                        question_id=question_id,
                        selected_answer=["A", "B", "C", "D"][idx % 4],
                        time_spent_seconds=10 + idx,
                    )
                ]
            )
            barrier.wait(timeout=10)
            resp = save_answers(test_id, attempt_id, payload, db=db, current_user=user)
            with results_lock:
                results.append(("ok", resp))
        except Exception as exc:
            db.rollback()
            with results_lock:
                results.append(("err", exc))
        finally:
            db.close()

    threads = [threading.Thread(target=_run_save, args=(i,)) for i in range(num_threads)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=15)

    assert len(results) == num_threads
    errors = [item for kind, item in results if kind == "err"]
    assert not errors, f"Concurrent save_answers raised errors: {errors!r}"
    assert all(
        not isinstance(item, IntegrityError) and item == {"message": "Saved"}
        for _, item in results
    )

    with SessionLocal() as s:
        rows = s.query(UserAnswer).filter_by(attempt_id=attempt_id).all()
        assert len(rows) == 1
        assert rows[0].question_id == question_id

        # Seed deterministic saved answer "B" before testing save vs submit serialization.
        rows[0].selected_answer = "B"
        rows[0].time_spent_seconds = 12
        s.commit()

    # 2. Serialize save_answers against an in-flight submit_test holding the row lock.
    in_submit_eval = threading.Event()
    release_submit = threading.Event()
    real_evaluate = attempts_module._evaluate_submission

    def _blocking_evaluate(test_obj, answers):
        in_submit_eval.set()
        assert release_submit.wait(timeout=10)
        return real_evaluate(test_obj, answers)

    monkeypatch.setattr(attempts_module, "_evaluate_submission", _blocking_evaluate)

    submit_outcome: list[object] = []
    save_outcome: list[object] = []
    save_finished = threading.Event()

    def _run_submit() -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            payload = BulkAnswerSubmit(
                answers=[
                    AnswerSubmit(
                        question_id=question_id,
                        selected_answer="B",
                        time_spent_seconds=12,
                    )
                ]
            )
            submit_outcome.append(
                submit_test(test_id, attempt_id, payload, db=db, current_user=user)
            )
        except Exception as exc:
            db.rollback()
            submit_outcome.append(exc)
        finally:
            db.close()

    def _run_blocked_save() -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            payload = BulkAnswerSubmit(
                answers=[
                    AnswerSubmit(
                        question_id=question_id,
                        selected_answer="C",
                        time_spent_seconds=99,
                    )
                ]
            )
            save_outcome.append(
                save_answers(test_id, attempt_id, payload, db=db, current_user=user)
            )
        except Exception as exc:
            db.rollback()
            save_outcome.append(exc)
        finally:
            save_finished.set()
            db.close()

    submit_thread = threading.Thread(target=_run_submit)
    save_thread = threading.Thread(target=_run_blocked_save)
    submit_thread.start()
    assert in_submit_eval.wait(timeout=10)

    save_thread.start()
    # Confirm save_answers is blocked waiting for submit_test's row lock on Postgres.
    with SessionLocal() as monitor_db:
        saw_lock_wait = False
        for _ in range(20):
            blocked_count = monitor_db.execute(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() "
                    "AND wait_event_type = 'Lock'"
                )
            ).scalar()
            if blocked_count and blocked_count >= 1:
                saw_lock_wait = True
                break
            threading.Event().wait(0.05)

    assert not save_finished.is_set(), "save_answers bypassed submit_test row lock"
    assert saw_lock_wait, "Expected save_answers to block on PostgreSQL row lock"

    release_submit.set()
    submit_thread.join(timeout=10)
    save_thread.join(timeout=10)

    assert len(submit_outcome) == 1
    assert isinstance(submit_outcome[0], dict)
    assert submit_outcome[0]["status"] == TestStatus.submitted
    assert submit_outcome[0]["score"] == 1.0

    assert len(save_outcome) == 1
    assert isinstance(save_outcome[0], HTTPException)
    assert save_outcome[0].status_code == 400
    assert save_outcome[0].detail == "Invalid attempt"

    with SessionLocal() as s:
        persisted = s.query(UserAnswer).filter_by(attempt_id=attempt_id).one()
        assert persisted.selected_answer == "B"
        assert persisted.time_spent_seconds == 12


@pytest.mark.skipif(
    not os.getenv("TEST_POSTGRES_URL"),
    reason="Requires TEST_POSTGRES_URL pointing to a local gp_test* PostgreSQL DB",
)
def test_postgres_concurrent_update_violations_is_monotonic(pg_db):
    SessionLocal, user_id, test_id, _ = pg_db

    with SessionLocal() as s:
        attempt = TestAttempt(
            user_id=user_id,
            test_id=test_id,
            status=TestStatus.in_progress,
            started_at=datetime.now(timezone.utc),
        )
        s.add(attempt)
        s.commit()
        s.refresh(attempt)
        attempt_id = attempt.id

    updates = [
        (9, 4),
        (2, 8),
        (7, 1),
        (1, 11),
        (10, 2),
        (4, 6),
        (8, 3),
        (3, 5),
    ]
    barrier = threading.Barrier(len(updates))
    outcomes: list[tuple[str, object]] = []
    outcomes_lock = threading.Lock()

    def _run_patch(tab_val: int, fs_val: int) -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            payload = ViolationUpdate(
                tab_violations=tab_val,
                fullscreen_violations=fs_val,
            )
            barrier.wait(timeout=10)
            resp = update_violations(
                test_id, attempt_id, payload, db=db, current_user=user
            )
            with outcomes_lock:
                outcomes.append(("ok", resp))
        except HTTPException as exc:
            db.rollback()
            with outcomes_lock:
                outcomes.append(("http", exc.status_code))
        except Exception as exc:
            db.rollback()
            with outcomes_lock:
                outcomes.append(("err", exc))
        finally:
            db.close()

    threads = [
        threading.Thread(target=_run_patch, args=(tab_val, fs_val))
        for tab_val, fs_val in updates
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=15)

    assert len(outcomes) == len(updates)
    unexpected = [val for kind, val in outcomes if kind == "err"]
    assert not unexpected, f"Concurrent update_violations raised 5xx/unexpected error: {unexpected!r}"
    http_5xx = [code for kind, code in outcomes if kind == "http" and isinstance(code, int) and code >= 500]
    assert not http_5xx, f"Concurrent update_violations returned 5xx: {http_5xx!r}"
    assert all(kind == "ok" and val == {"message": "Updated"} for kind, val in outcomes)

    with SessionLocal() as s:
        refreshed = s.get(TestAttempt, attempt_id)
        assert refreshed is not None
        assert refreshed.tab_violations == max(tab for tab, _ in updates)
        assert refreshed.fullscreen_violations == max(fs for _, fs in updates)


@pytest.mark.skipif(
    not os.getenv("TEST_POSTGRES_URL"),
    reason="Requires TEST_POSTGRES_URL pointing to a local gp_test* PostgreSQL DB",
)
def test_postgres_concurrent_start_test_finalizes_expired_once_and_creates_single_practice_attempt(
    pg_db,
):
    SessionLocal, user_id, test_id, question_id = pg_db

    with SessionLocal() as s:
        test_obj = s.get(Test, test_id)
        assert test_obj is not None
        expired_attempt = TestAttempt(
            user_id=user_id,
            test_id=test_id,
            status=TestStatus.in_progress,
            started_at=(
                datetime.now(timezone.utc)
                - timedelta(minutes=test_obj.duration_minutes)
                - SUBMISSION_GRACE_PERIOD
                - timedelta(minutes=2)
            ),
        )
        s.add(expired_attempt)
        s.commit()
        s.refresh(expired_attempt)
        expired_id = expired_attempt.id
        expected_deadline = _attempt_deadline(expired_attempt, test_obj)

        s.add(
            UserAnswer(
                attempt_id=expired_id,
                question_id=question_id,
                selected_answer="B",
                time_spent_seconds=14,
            )
        )
        s.commit()

    num_threads = 8
    barrier = threading.Barrier(num_threads)
    outcomes: list[tuple[str, object]] = []
    outcomes_lock = threading.Lock()

    def _run_start() -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            barrier.wait(timeout=10)
            resp = start_test(test_id, db=db, current_user=user)
            with outcomes_lock:
                outcomes.append(("ok", resp))
        except Exception as exc:
            db.rollback()
            with outcomes_lock:
                outcomes.append(("err", exc))
        finally:
            db.close()

    threads = [threading.Thread(target=_run_start) for _ in range(num_threads)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=15)

    assert len(outcomes) == num_threads
    errors = [val for kind, val in outcomes if kind == "err"]
    assert not errors, f"Concurrent start_test raised errors: {errors!r}"
    payloads = [val for _, val in outcomes if isinstance(val, dict)]
    assert len(payloads) == num_threads
    assert all(p["status"] == TestStatus.in_progress for p in payloads)
    assert all(p["attempt_number"] == 2 for p in payloads)
    returned_ids = {p["id"] for p in payloads}
    assert len(returned_ids) == 1
    new_attempt_id = next(iter(returned_ids))
    assert new_attempt_id != expired_id

    with SessionLocal() as s:
        attempts = (
            s.query(TestAttempt)
            .filter_by(user_id=user_id, test_id=test_id)
            .order_by(TestAttempt.id.asc())
            .all()
        )
        submitted = [a for a in attempts if a.status == TestStatus.submitted]
        in_progress = [a for a in attempts if a.status == TestStatus.in_progress]
        assert len(submitted) == 1
        assert submitted[0].id == expired_id
        assert submitted[0].score == 1.0
        assert submitted[0].submitted_at is not None
        assert submitted[0].submitted_at.astimezone(timezone.utc) == expected_deadline
        assert len(in_progress) == 1
        assert in_progress[0].id == new_attempt_id

        finalized_answers = s.query(UserAnswer).filter_by(attempt_id=expired_id).all()
        assert len(finalized_answers) == 1
        assert finalized_answers[0].question_id == question_id
        assert finalized_answers[0].selected_answer == "B"
        assert finalized_answers[0].is_correct is True
        assert finalized_answers[0].marks_awarded == 1.0
        assert finalized_answers[0].time_spent_seconds == 14
        assert s.query(UserAnswer).filter_by(attempt_id=new_attempt_id).count() == 0


@pytest.mark.skipif(
    not os.getenv("TEST_POSTGRES_URL"),
    reason="Requires TEST_POSTGRES_URL pointing to a local gp_test* PostgreSQL DB",
)
def test_postgres_concurrent_start_test_and_late_submit_serialize(pg_db, monkeypatch):
    SessionLocal, user_id, test_id, question_id = pg_db

    # 1. Deterministic lock-order serialization: submit_test holds attempt lock while start_test waits.
    with SessionLocal() as s:
        test_obj = s.get(Test, test_id)
        assert test_obj is not None
        expired_1 = TestAttempt(
            user_id=user_id,
            test_id=test_id,
            status=TestStatus.in_progress,
            started_at=(
                datetime.now(timezone.utc)
                - timedelta(minutes=test_obj.duration_minutes)
                - SUBMISSION_GRACE_PERIOD
                - timedelta(minutes=2)
            ),
        )
        s.add(expired_1)
        s.commit()
        s.refresh(expired_1)
        attempt_1_id = expired_1.id
        s.add(
            UserAnswer(
                attempt_id=attempt_1_id,
                question_id=question_id,
                selected_answer="B",
                time_spent_seconds=15,
            )
        )
        s.commit()

    in_submit_eval = threading.Event()
    release_submit = threading.Event()
    real_evaluate = attempts_module._evaluate_submission

    def _blocking_evaluate(test_arg, answers_arg):
        in_submit_eval.set()
        assert release_submit.wait(timeout=10)
        return real_evaluate(test_arg, answers_arg)

    monkeypatch.setattr(attempts_module, "_evaluate_submission", _blocking_evaluate)

    submit_res: list[object] = []
    start_res: list[object] = []
    start_done = threading.Event()

    def _run_late_submit(target_id: int) -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            payload = BulkAnswerSubmit(
                answers=[
                    AnswerSubmit(
                        question_id=question_id,
                        selected_answer="C",
                        time_spent_seconds=99,
                    )
                ]
            )
            submit_res.append(
                submit_test(test_id, target_id, payload, db=db, current_user=user)
            )
        except Exception as exc:
            db.rollback()
            submit_res.append(exc)
        finally:
            db.close()

    def _run_concurrent_start() -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            start_res.append(start_test(test_id, db=db, current_user=user))
        except Exception as exc:
            db.rollback()
            start_res.append(exc)
        finally:
            start_done.set()
            db.close()

    t_submit = threading.Thread(target=_run_late_submit, args=(attempt_1_id,))
    t_start = threading.Thread(target=_run_concurrent_start)
    t_submit.start()
    assert in_submit_eval.wait(timeout=10)

    t_start.start()
    with SessionLocal() as monitor_db:
        saw_lock_wait = False
        for _ in range(20):
            blocked = monitor_db.execute(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database() "
                    "AND wait_event_type = 'Lock'"
                )
            ).scalar()
            if blocked and blocked >= 1:
                saw_lock_wait = True
                break
            threading.Event().wait(0.05)

    assert not start_done.is_set(), "start_test bypassed submit_test row lock"
    assert saw_lock_wait, "Expected start_test to block on PostgreSQL row lock"

    release_submit.set()
    t_submit.join(timeout=10)
    t_start.join(timeout=10)

    assert len(submit_res) == 1 and isinstance(submit_res[0], dict)
    assert submit_res[0]["status"] == TestStatus.submitted
    assert submit_res[0]["score"] == 1.0
    assert len(start_res) == 1 and isinstance(start_res[0], dict)
    assert start_res[0]["id"] != attempt_1_id
    assert start_res[0]["status"] == TestStatus.in_progress
    assert start_res[0]["attempt_number"] == 2

    # 2. Free barrier race between start_test and late submit_test on a practice attempt.
    monkeypatch.undo()
    with SessionLocal() as s:
        practice = s.query(TestAttempt).filter_by(id=start_res[0]["id"]).one()
        practice.started_at -= timedelta(hours=2)
        s.commit()
        practice_id = practice.id

    barrier = threading.Barrier(2)
    race_submit: list[object] = []
    race_start: list[object] = []

    def _barrier_submit() -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            payload = BulkAnswerSubmit(answers=[])
            barrier.wait(timeout=10)
            race_submit.append(
                submit_test(test_id, practice_id, payload, db=db, current_user=user)
            )
        except Exception as exc:
            db.rollback()
            race_submit.append(exc)
        finally:
            db.close()

    def _barrier_start() -> None:
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == user_id).one()
            barrier.wait(timeout=10)
            race_start.append(start_test(test_id, db=db, current_user=user))
        except Exception as exc:
            db.rollback()
            race_start.append(exc)
        finally:
            db.close()

    rt_submit = threading.Thread(target=_barrier_submit)
    rt_start = threading.Thread(target=_barrier_start)
    rt_submit.start()
    rt_start.start()
    rt_submit.join(timeout=10)
    rt_start.join(timeout=10)

    assert len(race_submit) == 1 and isinstance(race_submit[0], HTTPException)
    assert race_submit[0].status_code in (400, 404)
    assert len(race_start) == 1 and isinstance(race_start[0], dict)
    assert race_start[0]["status"] == TestStatus.in_progress
    assert race_start[0]["attempt_number"] == 2

    with SessionLocal() as s:
        assert s.query(TestAttempt).filter_by(user_id=user_id, test_id=test_id, status=TestStatus.submitted).count() == 1
        assert s.query(TestAttempt).filter_by(user_id=user_id, test_id=test_id, status=TestStatus.in_progress).count() == 1
