"""Persist the source RKAS row ID on Draft RKAS items."""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c3f5a1d9e7b2"
down_revision: Union[str, Sequence[str], None] = "a9b5c3d7e2f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    inspector = sa.inspect(op.get_bind())
    if "draft_rkas_item" not in inspector.get_table_names():
        return
    columns = {column["name"] for column in inspector.get_columns("draft_rkas_item")}
    if "source_item_id" not in columns:
        op.add_column(
            "draft_rkas_item",
            sa.Column("source_item_id", sa.String(), nullable=True),
        )


def downgrade():
    inspector = sa.inspect(op.get_bind())
    if "draft_rkas_item" not in inspector.get_table_names():
        return
    columns = {column["name"] for column in inspector.get_columns("draft_rkas_item")}
    if "source_item_id" in columns:
        op.drop_column("draft_rkas_item", "source_item_id")
