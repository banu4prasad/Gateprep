from datetime import datetime, timedelta, timezone
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import get_current_user
from app.api.routes.tests import router as t_router
from app.api.routes.tests.helpers import MAX_REATTEMPTS
from app.core.database import Base, get_db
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


class InProgressAttemptsAndDetailTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.SessionLocal = sessionmaker(bind=self.engine, expire_on_commit=False)

        db = self.SessionLocal()
        try:
            self.aspirant = User(
                email="student@example.com",
                full_name="Student",
                role=UserRole.aspirant,
                is_active=True,
                current_session_id="sess-aspirant",
                session_started_at=datetime.now(timezone.utc),
            )
            self.admin = User(
                email="admin@example.com",
                full_name="Admin",
                role=UserRole.admin,
                is_active=True,
                current_session_id="sess-admin",
                session_started_at=datetime.now(timezone.utc),
            )
            self.published_test = Test(
                title="OS Mock",
                duration_minutes=60,
                total_marks=4,
                is_published=True,
            )
            self.draft_test = Test(
                title="Draft Mock",
                duration_minutes=60,
                total_marks=2,
                is_published=False,
            )
            self.expired_test = Test(
                title="Expired Mock",
                duration_minutes=30,
                total_marks=2,
                is_published=True,
            )
            self.first_test = Test(
                title="DBMS First Attempt",
                duration_minutes=45,
                total_marks=2,
                is_published=True,
            )
            db.add_all([self.aspirant, self.admin, self.published_test, self.first_test, self.draft_test, self.expired_test])
            db.commit()
            for obj in (self.aspirant, self.admin, self.published_test, self.first_test, self.draft_test, self.expired_test):
                db.refresh(obj)

            q1 = Question(
                test_id=self.published_test.id,
                question_type=QuestionType.mcq,
                question_text="Q1",
                options=["A", "B", "C", "D"],
                correct_answer="A",
                marks=2,
                negative_marks=0.66,
            )
            q2 = Question(
                test_id=self.published_test.id,
                question_type=QuestionType.nat,
                question_text="Q2",
                options=[],
                correct_answer="4",
                marks=2,
                negative_marks=0,
            )
            db.add_all([q1, q2])
            db.commit()
            db.refresh(q1)
            db.refresh(q2)

            now = datetime.now(timezone.utc)
            active = TestAttempt(
                user_id=self.aspirant.id,
                test_id=self.published_test.id,
                status=TestStatus.in_progress,
                started_at=now - timedelta(minutes=10),
            )
            first_active = TestAttempt(
                user_id=self.aspirant.id,
                test_id=self.first_test.id,
                status=TestStatus.in_progress,
                started_at=now - timedelta(minutes=5),
            )
            draft_attempt = TestAttempt(
                user_id=self.aspirant.id,
                test_id=self.draft_test.id,
                status=TestStatus.in_progress,
                started_at=now - timedelta(minutes=5),
            )
            expired_attempt = TestAttempt(
                user_id=self.aspirant.id,
                test_id=self.expired_test.id,
                status=TestStatus.in_progress,
                started_at=now - timedelta(minutes=90),
            )
            submitted_attempt = TestAttempt(
                user_id=self.aspirant.id,
                test_id=self.published_test.id,
                status=TestStatus.submitted,
                started_at=now - timedelta(hours=3),
                submitted_at=now - timedelta(hours=2),
                score=2,
                total_marks=4,
            )
            admin_draft = TestAttempt(
                user_id=self.admin.id,
                test_id=self.draft_test.id,
                status=TestStatus.in_progress,
                started_at=now - timedelta(minutes=5),
            )
            db.add_all([active, first_active, draft_attempt, expired_attempt, submitted_attempt, admin_draft])
            db.commit()
            db.refresh(active)
            db.refresh(first_active)

            # One answered, one blank — only non-blank counts.
            db.add_all([
                UserAnswer(attempt_id=active.id, question_id=q1.id, selected_answer="A"),
                UserAnswer(attempt_id=active.id, question_id=q2.id, selected_answer="   "),
            ])
            db.commit()
            self.active_id = active.id
            self.first_active_id = first_active.id
        finally:
            db.close()

        self.current_user = self.aspirant
        app = FastAPI()
        app.include_router(t_router)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        def override_user():
            return self.current_user

        app.dependency_overrides[get_db] = override_get_db
        app.dependency_overrides[get_current_user] = override_user
        self.client = TestClient(app)

    def test_in_progress_filters_expired_submitted_and_unpublished_for_aspirants(self):
        res = self.client.get("/tests/my/in-progress")
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(len(data), 2)
        by_id = {row["attempt_id"]: row for row in data}
        self.assertIn(self.active_id, by_id)
        self.assertIn(self.first_active_id, by_id)

        practice_row = by_id[self.active_id]
        self.assertEqual(practice_row["test_id"], self.published_test.id)
        self.assertEqual(practice_row["test_title"], "OS Mock")
        self.assertEqual(practice_row["question_count"], 2)
        self.assertEqual(practice_row["answered_count"], 1)
        self.assertTrue(practice_row["is_practice"])
        self.assertIn("expires_at", practice_row)

        first_row = by_id[self.first_active_id]
        self.assertEqual(first_row["test_id"], self.first_test.id)
        self.assertFalse(first_row["is_practice"])

    def test_in_progress_includes_unpublished_for_admins(self):
        self.current_user = self.admin
        res = self.client.get("/tests/my/in-progress")
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(len(data), 1)
        self.assertEqual(data[0]["test_id"], self.draft_test.id)

    def test_detail_response_includes_max_attempts(self):
        from fastapi_cache import FastAPICache
        from fastapi_cache.backends.inmemory import InMemoryBackend

        FastAPICache.init(InMemoryBackend(), prefix="test-detail")
        res = self.client.get(f"/tests/{self.published_test.id}")
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["max_attempts"], MAX_REATTEMPTS + 1)
