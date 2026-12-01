import importlib.util
import io
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine

MIGRATION_PATH = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "a4c9e2f1b8d3_normalize_user_email_case.py"
)


def _load_migration():
    spec = importlib.util.spec_from_file_location(
        "normalize_user_email_case_migration", MIGRATION_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_migration_aborts_with_clear_error_on_case_insensitive_duplicates():
    migration = _load_migration()
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)"))
        conn.execute(
            sa.text(
                "INSERT INTO users (id, email) VALUES "
                "(1, 'Alice@Test.com'), (2, 'alice@test.com')"
            )
        )
        with pytest.raises(RuntimeError, match="duplicate"):
            migration._abort_on_case_insensitive_duplicates(conn)


def test_migration_passes_duplicate_check_when_emails_are_case_insensitive_unique():
    migration = _load_migration()
    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)"))
        conn.execute(
            sa.text(
                "INSERT INTO users (id, email) VALUES "
                "(1, 'Alice@Test.com'), (2, 'bob@test.com')"
            )
        )
        migration._abort_on_case_insensitive_duplicates(conn)


def test_migration_generates_expected_postgres_sql_for_upgrade_and_downgrade(
    monkeypatch,
):
    migration = _load_migration()
    buf = io.StringIO()
    ctx = MigrationContext.configure(
        url="postgresql://user:pass@localhost/db",
        opts={"as_sql": True, "output_buffer": buf},
    )
    ops = Operations(ctx)
    monkeypatch.setattr(migration, "op", ops)

    migration.upgrade()
    upgrade_sql = buf.getvalue()
    assert "SELECT lower(email) FROM users GROUP BY 1 HAVING count(*) > 1" in upgrade_sql
    assert "UPDATE users SET email = lower(email)" in upgrade_sql
    assert (
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower "
        "ON users (lower(email))"
    ) in upgrade_sql

    buf.seek(0)
    buf.truncate(0)
    migration.downgrade()
    downgrade_sql = buf.getvalue()
    assert "DROP INDEX IF EXISTS uq_users_email_lower" in downgrade_sql
