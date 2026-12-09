"""Persist Draft RKAS activity codes for BOSP component recaps.

Revision ID: d1e2f3a4b5c6
Revises: c8d42f6a91e3
Create Date: 2026-12-05 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d1e2f3a4b5c6"
down_revision: Union[str, Sequence[str], None] = "c8d42f6a91e3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "activity_code" not in columns:
        op.add_column(
            "draft_rkas_item",
            sa.Column("activity_code", sa.String(), nullable=False, server_default=""),
        )


def downgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "activity_code" in columns:
        op.drop_column("draft_rkas_item", "activity_code")
