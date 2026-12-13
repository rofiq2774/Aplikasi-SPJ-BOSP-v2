"""Persist ARKAS active state for RKAS revisions."""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f6a31c9d2b84"
down_revision: Union[str, Sequence[str], None] = "e4c2b9f1a6d8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if "rkas_anggaran" not in inspector.get_table_names():
        return
    columns = {column["name"] for column in inspector.get_columns("rkas_anggaran")}
    if "is_active" not in columns:
        op.add_column(
            "rkas_anggaran",
            sa.Column("is_active", sa.Boolean(), nullable=True),
        )


def downgrade():
    inspector = sa.inspect(op.get_bind())
    if "rkas_anggaran" not in inspector.get_table_names():
        return
    columns = {column["name"] for column in inspector.get_columns("rkas_anggaran")}
    if "is_active" in columns:
        op.drop_column("rkas_anggaran", "is_active")
