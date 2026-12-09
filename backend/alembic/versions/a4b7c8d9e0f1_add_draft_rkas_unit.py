"""Persist editable Draft RKAS units.

Revision ID: a4b7c8d9e0f1
Revises: d1e2f3a4b5c6
Create Date: 2026-12-07 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a4b7c8d9e0f1"
down_revision: Union[str, Sequence[str], None] = "d1e2f3a4b5c6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "unit" not in columns:
        op.add_column(
            "draft_rkas_item",
            sa.Column("unit", sa.String(), nullable=False, server_default=""),
        )


def downgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "unit" in columns:
        op.drop_column("draft_rkas_item", "unit")
