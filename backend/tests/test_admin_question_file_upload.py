import asyncio
import json
import threading
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import require_admin
from app.api.routes.admin import questions as admin_questions
from app.api.routes.admin import router
from app.core.database import Base, get_db
from app.models.models import Question, QuestionType, Test, User, UserRole


class AdminQuestionFileUploadTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.SessionLocal = sessionmaker(bind=self.engine)

        db = self.SessionLocal()
        try:
            self.admin = User(email="admin@example.com", full_name="Admin", role=UserRole.admin)
            self.test = Test(title="File import", created_by=1, total_marks=0.0)
            db.add_all([self.admin, self.test])
            db.commit()
            db.refresh(self.admin)
            db.refresh(self.test)
            self.test_id = self.test.id
        finally:
            db.close()

        app = FastAPI()
        app.include_router(router)

        def override_get_db():
            db = self.SessionLocal()
            try:
                yield db
            finally:
                db.close()

        def override_require_admin():
            return self.admin

        app.dependency_overrides[get_db] = override_get_db
        app.dependency_overrides[require_admin] = override_require_admin
        self.app = app
        self.client = TestClient(app)

    def test_upload_questions_file_imports_valid_questions(self):
        payload = {
            "questions": [
                {
                    "question_type": "mcq",
                    "question_text": "Pick the stable sort.",
                    "options": ["Quick sort", "Heap sort", "Merge sort", "Selection sort"],
                    "correct_answer": "C",
                    "marks": 2,
                    "negative_marks": 0.66,
                    "order_index": 4,
                    "subject": "Algorithms",
                    "topic": "Sorting",
                }
            ]
        }

        response = self.client.post(
            f"/admin/tests/{self.test_id}/questions/upload-file",
            files={"file": ("questions.json", json.dumps(payload), "application/json")},
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["imported_count"], 1)

        db = self.SessionLocal()
        try:
            question = db.query(Question).one()
            test = db.query(Test).filter(Test.id == self.test_id).one()
            self.assertEqual(question.question_type, QuestionType.mcq)
            self.assertEqual(question.correct_answer, "C")
            self.assertEqual(question.order_index, 4)
            self.assertEqual(test.total_marks, 2.0)
        finally:
            db.close()

    def test_upload_questions_file_assigns_indexes_when_omitted(self):
        db = self.SessionLocal()
        try:
            existing_question = Question(
                test_id=self.test_id,
                question_type=QuestionType.mcq,
                question_text="Existing question",
                options=["A", "B", "C", "D"],
                correct_answer="A",
                marks=1.0,
                negative_marks=0.33,
                order_index=2,
            )
            db.add(existing_question)
            db.commit()
        finally:
            db.close()

        payload = {
            "questions": [
                {
                    "question_type": "mcq",
                    "question_text": "Imported question one",
                    "options": ["A", "B", "C", "D"],
                    "correct_answer": "A",
                },
                {
                    "question_type": "mcq",
                    "question_text": "Imported question two",
                    "options": ["A", "B", "C", "D"],
                    "correct_answer": "B",
                },
            ]
        }

        response = self.client.post(
            f"/admin/tests/{self.test_id}/questions/upload-file",
            files={"file": ("questions.json", json.dumps(payload), "application/json")},
        )

        self.assertEqual(response.status_code, 201)
        db = self.SessionLocal()
        try:
            imported = (
                db.query(Question)
                .filter(
                    Question.test_id == self.test_id,
                    Question.question_text.in_(
                        ["Imported question one", "Imported question two"]
                    ),
                )
                .order_by(Question.question_text)
                .all()
            )
            self.assertEqual([question.order_index for question in imported], [3, 4])
        finally:
            db.close()

    def test_upload_questions_file_accepts_nat_colon_range(self):
        payload = {
            "questions": [
                {
                    "question_type": "nat",
                    "question_text": "Probability that the slot is empty.",
                    "options": [],
                    "correct_answer": "0.44:0.45",
                    "marks": 2,
                    "negative_marks": 0,
                    "order_index": 17,
                }
            ]
        }

        response = self.client.post(
            f"/admin/tests/{self.test_id}/questions/upload-file",
            files={"file": ("questions.json", json.dumps(payload), "application/json")},
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["imported_count"], 1)

        db = self.SessionLocal()
        try:
            question = db.query(Question).one()
            self.assertEqual(question.question_type, QuestionType.nat)
            self.assertEqual(question.correct_answer, "0.44:0.45")
            self.assertEqual(question.order_index, 17)
        finally:
            db.close()

    def test_upload_questions_file_rejects_invalid_questions_without_insert(self):
        payload = [
            {
                "question_type": "mcq",
                "question_text": "Bad answer",
                "options": ["A", "B", "C", "D"],
                "correct_answer": "Z",
            }
        ]

        response = self.client.post(
            f"/admin/tests/{self.test_id}/questions/upload-file",
            files={"file": ("questions.json", json.dumps(payload), "application/json")},
        )

        self.assertEqual(response.status_code, 422)
        self.assertIn("errors", response.json()["detail"])

        db = self.SessionLocal()
        try:
            self.assertEqual(db.query(Question).count(), 0)
        finally:
            db.close()

    def test_admin_can_update_imported_question_and_total_marks(self):
        db = self.SessionLocal()
        try:
            question = Question(
                test_id=self.test_id,
                question_type=QuestionType.mcq,
                question_text="Imported question",
                options=["A1", "B1", "C1", "D1"],
                correct_answer="A",
                marks=2.0,
                negative_marks=0.66,
                order_index=0,
            )
            test = db.query(Test).filter(Test.id == self.test_id).one()
            test.total_marks = 2.0
            db.add(question)
            db.commit()
            db.refresh(question)
            question_id = question.id
        finally:
            db.close()

        payload = {
            "question_type": "msq",
            "question_text": "Corrected question",
            "options": ["A2", "B2", "C2", "D2"],
            "correct_answer": "A,C",
            "marks": 3.0,
            "negative_marks": 0.33,
            "subject": "Data Structures",
            "topic": "Trees",
        }

        response = self.client.patch(
            f"/admin/tests/{self.test_id}/questions/{question_id}",
            json=payload,
        )

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["question_type"], "msq")
        self.assertEqual(body["question_text"], "Corrected question")
        self.assertEqual(body["options"], ["A2", "B2", "C2", "D2"])
        self.assertEqual(body["correct_answer"], "A,C")
        self.assertEqual(body["negative_marks"], 0.0)

        db = self.SessionLocal()
        try:
            question = db.query(Question).filter(Question.id == question_id).one()
            test = db.query(Test).filter(Test.id == self.test_id).one()
            self.assertEqual(question.question_type, QuestionType.msq)
            self.assertEqual(question.marks, 3.0)
            self.assertEqual(test.total_marks, 3.0)
        finally:
            db.close()

    def test_delete_question_recalculates_test_total_marks(self):
        db = self.SessionLocal()
        try:
            questions = [
                Question(
                    test_id=self.test_id,
                    question_type=QuestionType.mcq,
                    question_text=f"Question {marks}",
                    options=["A", "B", "C", "D"],
                    correct_answer="A",
                    marks=marks,
                    negative_marks=0.0,
                    order_index=index,
                )
                for index, marks in enumerate((2.0, 3.0))
            ]
            test = db.query(Test).filter(Test.id == self.test_id).one()
            test.total_marks = 5.0
            db.add_all(questions)
            db.commit()
            db.refresh(questions[0])
            deleted_question_id = questions[0].id
        finally:
            db.close()

        response = self.client.delete(
            f"/admin/tests/{self.test_id}/questions/{deleted_question_id}"
        )

        self.assertEqual(response.status_code, 200)
        db = self.SessionLocal()
        try:
            test = db.query(Test).filter(Test.id == self.test_id).one()
            self.assertEqual(test.total_marks, 3.0)
            self.assertEqual(
                db.query(Question).filter(Question.test_id == self.test_id).count(),
                1,
            )
        finally:
            db.close()

    def test_update_question_rejects_invalid_answer(self):
        db = self.SessionLocal()
        try:
            question = Question(
                test_id=self.test_id,
                question_type=QuestionType.mcq,
                question_text="Imported question",
                options=["A1", "B1", "C1", "D1"],
                correct_answer="A",
                marks=2.0,
                negative_marks=0.66,
                order_index=0,
            )
            db.add(question)
            db.commit()
            db.refresh(question)
            question_id = question.id
        finally:
            db.close()

        response = self.client.patch(
            f"/admin/tests/{self.test_id}/questions/{question_id}",
            json={
                "question_type": "mcq",
                "question_text": "Still invalid",
                "options": ["A", "B", "C", "D"],
                "correct_answer": "Z",
                "marks": 2.0,
                "negative_marks": 0.66,
            },
        )

        self.assertEqual(response.status_code, 422)

    def test_upload_questions_file_checks_test_exists_before_parsing_file(self):
        response = self.client.post(
            "/admin/tests/99999/questions/upload-file",
            files={"file": ("broken.json", "{not valid json", "application/json")},
        )
        self.assertEqual(response.status_code, 404)

    def test_upload_questions_file_offloads_parse_validate_and_persist_to_threadpool(self):
        payload = {
            "questions": [
                {
                    "question_type": "mcq",
                    "question_text": "Threaded import question",
                    "options": ["A", "B", "C", "D"],
                    "correct_answer": "A",
                }
            ]
        }
        orig_parse = admin_questions._parse_json_bytes
        orig_validate = admin_questions._validate_raw_questions
        orig_persist = admin_questions._persist_imported_questions
        recorded_threads = {}

        def tracked_parse(contents):
            recorded_threads["parse"] = threading.get_ident()
            return orig_parse(contents)

        def tracked_validate(raw):
            recorded_threads["validate"] = threading.get_ident()
            return orig_validate(raw)

        def tracked_persist(*args, **kwargs):
            recorded_threads["persist"] = threading.get_ident()
            return orig_persist(*args, **kwargs)

        async def run_request():
            loop_thread = threading.get_ident()
            transport = httpx.ASGITransport(app=self.app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://testserver"
            ) as async_client:
                resp = await async_client.post(
                    f"/admin/tests/{self.test_id}/questions/upload-file",
                    files={
                        "file": (
                            "questions.json",
                            json.dumps(payload),
                            "application/json",
                        )
                    },
                )
            return loop_thread, resp

        with (
            patch.object(admin_questions, "_parse_json_bytes", side_effect=tracked_parse),
            patch.object(
                admin_questions, "_validate_raw_questions", side_effect=tracked_validate
            ),
            patch.object(
                admin_questions,
                "_persist_imported_questions",
                side_effect=tracked_persist,
            ),
        ):
            loop_thread, response = asyncio.run(run_request())

        self.assertEqual(response.status_code, 201)
        self.assertEqual(set(recorded_threads.keys()), {"parse", "validate", "persist"})
        for step_name, thread_id in recorded_threads.items():
            self.assertNotEqual(
                thread_id,
                loop_thread,
                f"{step_name} ran on the asyncio event loop thread",
            )

    def test_add_questions_and_file_upload_lock_test_row_for_update(self):
        captured_sql = []

        def capture_execute(orm_execute_state):
            if orm_execute_state.is_select:
                compiled = str(
                    orm_execute_state.statement.compile(dialect=postgresql.dialect())
                )
                captured_sql.append(compiled)

        event.listen(self.SessionLocal, "do_orm_execute", capture_execute)
        self.addCleanup(event.remove, self.SessionLocal, "do_orm_execute", capture_execute)

        add_resp = self.client.post(
            f"/admin/tests/{self.test_id}/questions",
            json={
                "questions": [
                    {
                        "question_type": "mcq",
                        "question_text": "Locked bulk question",
                        "options": ["A", "B", "C", "D"],
                        "correct_answer": "A",
                    }
                ]
            },
        )
        self.assertEqual(add_resp.status_code, 201)
        self.assertTrue(
            any("FROM tests" in sql and "FOR UPDATE" in sql for sql in captured_sql),
            f"Expected FOR UPDATE on tests in {captured_sql}",
        )

        captured_sql.clear()
        upload_resp = self.client.post(
            f"/admin/tests/{self.test_id}/questions/upload-file",
            files={
                "file": (
                    "questions.json",
                    json.dumps(
                        {
                            "questions": [
                                {
                                    "question_type": "mcq",
                                    "question_text": "Locked file question",
                                    "options": ["A", "B", "C", "D"],
                                    "correct_answer": "B",
                                }
                            ]
                        }
                    ),
                    "application/json",
                )
            },
        )
        self.assertEqual(upload_resp.status_code, 201)
        self.assertTrue(
            any("FROM tests" in sql and "FOR UPDATE" in sql for sql in captured_sql),
            f"Expected FOR UPDATE on tests in {captured_sql}",
        )

    def test_update_question_locks_test_and_recomputes_total_marks_via_sum(self):
        db = self.SessionLocal()
        try:
            q1 = Question(
                test_id=self.test_id,
                question_type=QuestionType.mcq,
                question_text="Q1",
                options=["A", "B", "C", "D"],
                correct_answer="A",
                marks=2.0,
                negative_marks=0.66,
                order_index=0,
            )
            q2 = Question(
                test_id=self.test_id,
                question_type=QuestionType.mcq,
                question_text="Q2",
                options=["A", "B", "C", "D"],
                correct_answer="B",
                marks=3.0,
                negative_marks=0.66,
                order_index=1,
            )
            test = db.query(Test).filter(Test.id == self.test_id).one()
            # Simulate a drifted cached total_marks from a prior concurrent write
            test.total_marks = 99.0
            db.add_all([q1, q2])
            db.commit()
            q1_id = q1.id
        finally:
            db.close()

        captured_sql = []

        def capture_execute(orm_execute_state):
            if orm_execute_state.is_select:
                compiled = str(
                    orm_execute_state.statement.compile(dialect=postgresql.dialect())
                )
                captured_sql.append(compiled)

        event.listen(self.SessionLocal, "do_orm_execute", capture_execute)
        self.addCleanup(event.remove, self.SessionLocal, "do_orm_execute", capture_execute)

        response = self.client.patch(
            f"/admin/tests/{self.test_id}/questions/{q1_id}",
            json={
                "question_type": "mcq",
                "question_text": "Q1 updated",
                "options": ["A", "B", "C", "D"],
                "correct_answer": "C",
                "marks": 4.0,
                "negative_marks": 0.66,
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            any("FROM tests" in sql and "FOR UPDATE" in sql for sql in captured_sql),
            f"Expected FOR UPDATE on tests in {captured_sql}",
        )

        db = self.SessionLocal()
        try:
            test = db.query(Test).filter(Test.id == self.test_id).one()
            self.assertEqual(test.total_marks, 7.0)
        finally:
            db.close()


if __name__ == "__main__":
    unittest.main()
