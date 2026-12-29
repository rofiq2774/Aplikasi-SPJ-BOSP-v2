"""Allow Draft RKAS rows without a matching item reference.

Revision ID: e7c4a9d2b613
Revises: c3f5a1d9e7b2
Create Date: 2026-12-19 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e7c4a9d2b613"
down_revision: Union[str, Sequence[str], None] = "c3f5a1d9e7b2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if "draft_rkas_item" not in inspector.get_table_names():
        return
    columns = {
        column["name"]: column
        for column in inspector.get_columns("draft_rkas_item")
    }
    reference_column = columns.get("master_barang_arkas_id")
    if reference_column and not reference_column["nullable"]:
        with op.batch_alter_table("draft_rkas_item") as batch_op:
            batch_op.alter_column(
                "master_barang_arkas_id",
                existing_type=sa.Integer(),
                existing_nullable=False,
                nullable=True,
            )


def downgrade():
    pass
