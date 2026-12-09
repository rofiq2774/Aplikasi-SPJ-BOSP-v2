"""Allow repeated Draft RKAS references with distinct row details.

Revision ID: c8d42f6a91e3
Revises: b12e8f39c4a6
Create Date: 2026-12-04 00:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c8d42f6a91e3"
down_revision: Union[str, Sequence[str], None] = "b12e8f39c4a6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade():
    if "draft_rkas_item" not in sa.inspect(op.get_bind()).get_table_names():
        return
    constraints = sa.inspect(op.get_bind()).get_unique_constraints(
        "draft_rkas_item"
    )
    if any(
        item.get("name") == "uq_draft_rkas_item_scope_reference"
        for item in constraints
    ):
        with op.batch_alter_table("draft_rkas_item") as batch_op:
            batch_op.drop_constraint(
                "uq_draft_rkas_item_scope_reference",
                type_="unique",
            )


def downgrade():
    # Repeated references may already have been saved with distinct details.
    pass
