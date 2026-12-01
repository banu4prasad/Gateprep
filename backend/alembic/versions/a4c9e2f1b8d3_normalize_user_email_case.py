"""normalize_user_email_case

Revision ID: a4c9e2f1b8d3
Revises: 0a90357cbfbe
Create Date: 2026-12-01 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "a4c9e2f1b8d3"
down_revision: Union[str, Sequence[str], None] = "0a90357cbfbe"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX_NAME = "uq_users_email_lower"
DUPLICATE_CHECK_SQL = (
    "SELECT lower(email) FROM users GROUP BY 1 HAVING count(*) > 1"
)


def _abort_on_case_insensitive_duplicates(bind: sa.Connection) -> None:
    result = bind.execute(sa.text(DUPLICATE_CHECK_SQL))
    if result is None:
        return
    duplicates = [row[0] for row in result.fetchall()]
    if duplicates:
        sample = ", ".join(str(email) for email in duplicates[:5])
        raise RuntimeError(
            "Cannot normalize user emails: found "
            f"{len(duplicates)} duplicate case-insensitive email group(s) "
            f"({sample}). Resolve duplicates before migrating."
        )


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    _abort_on_case_insensitive_duplicates(bind)
    op.execute(sa.text("UPDATE users SET email = lower(email)"))
    op.create_index(
        INDEX_NAME,
        "users",
        [sa.text("lower(email)")],
        unique=True,
        if_not_exists=True,
    )


def downgrade() -> None:
    """Downgrade schema."""
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.drop_index(INDEX_NAME, table_name="users", if_exists=True)
