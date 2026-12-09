"""Persist custom Draft RKAS item display names.

Revision ID: f2a6b8c0d4e1
Revises: a4b7c8d9e0f1
Create Date: 2026-12-07 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f2a6b8c0d4e1"
down_revision: Union[str, Sequence[str], None] = "a4b7c8d9e0f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "nama_barang_custom" not in columns:
        op.add_column(
            "draft_rkas_item",
            sa.Column(
                "nama_barang_custom",
                sa.Text(),
                nullable=False,
                server_default="",
            ),
        )


def downgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    columns = {
        column["name"]
        for column in sa.inspect(op.get_bind()).get_columns("draft_rkas_item")
    }
    if "nama_barang_custom" in columns:
        op.drop_column("draft_rkas_item", "nama_barang_custom")
