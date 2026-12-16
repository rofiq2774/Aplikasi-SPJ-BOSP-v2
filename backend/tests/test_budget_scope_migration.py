import sqlite3
from contextlib import closing
import sys
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from budget_scope_migration import migrate_duplicate_budget_scopes
from database import Base, connect_database, encrypt_database_file
from models import (
    DraftRkasItem,
    Kwitansi,
    MasterBarangArkas,
    MasterKegiatanArkas,
    RekapPajak,
    RkasAnggaran,
    RkasItem,
    Transaksi,
)


OLD_BUDGET_ID = "budget-old"
NEW_BUDGET_ID = "budget-new"


def _create_database(path, *, same_pagu=True):
    engine = create_engine(f"sqlite:///{path}")
    Base.metadata.create_all(engine)

    with Session(engine) as session:
        old_context = RkasAnggaran(
            fiscal_year=2026,
            source_fund_id="1",
            source_fund_name="BOS Reguler",
            budget_id=OLD_BUDGET_ID,
            revision=102,
            pagu=164_160_000,
        )
        new_context = RkasAnggaran(
            fiscal_year=2026,
            source_fund_id="1",
            source_fund_name="BOS Reguler",
            budget_id=NEW_BUDGET_ID,
            revision=103,
            pagu=164_160_000 if same_pagu else 150_000_000,
        )
        session.add_all([old_context, new_context])
        session.flush()

        old_reference = MasterBarangArkas(
            fiscal_year=2026,
            source_fund_id="1",
            source_fund_name="BOS Reguler",
            kode_rekening="5.1",
            id_barang="old-item",
            nama_barang="Barang lama",
        )
        new_reference = MasterBarangArkas(
            fiscal_year=2026,
            source_fund_id="1",
            source_fund_name="BOS Reguler",
            kode_rekening="5.1",
            id_barang="new-item",
            nama_barang="Barang baru",
        )
        session.add_all([old_reference, new_reference])
        session.flush()

        session.add_all(
            [
                RkasItem(
                    rkas_anggaran_id=old_context.id,
                    item_id="old-rkas-item",
                    month=1,
                ),
                RkasItem(
                    rkas_anggaran_id=new_context.id,
                    item_id="new-rkas-item",
                    month=1,
                ),
                DraftRkasItem(
                    rkas_anggaran_id=old_context.id,
                    master_barang_arkas_id=old_reference.id,
                ),
                DraftRkasItem(
                    rkas_anggaran_id=new_context.id,
                    master_barang_arkas_id=new_reference.id,
                ),
                Transaksi(
                    tanggal="2026-01-01",
                    no_bukti="BPU-OLD",
                    uraian="Transaksi lama",
                    fiscal_year=2026,
                    source_fund_id="1",
                    source_fund_name="BOS Reguler",
                    budget_id=OLD_BUDGET_ID,
                ),
                Transaksi(
                    tanggal="2026-01-01",
                    no_bukti="BPU-NEW",
                    uraian="Transaksi baru",
                    fiscal_year=2026,
                    source_fund_id="1",
                    source_fund_name="BOS Reguler",
                    budget_id=NEW_BUDGET_ID,
                ),
                Kwitansi(
                    nomor_kwitansi="KW-OLD",
                    no_bukti="BPU-OLD",
                    tanggal="2026-01-01",
                    fiscal_year=2026,
                    source_fund_id="1",
                    source_fund_name="BOS Reguler",
                    budget_id=OLD_BUDGET_ID,
                ),
                Kwitansi(
                    nomor_kwitansi="KW-NEW",
                    no_bukti="BPU-NEW",
                    tanggal="2026-01-01",
                    fiscal_year=2026,
                    source_fund_id="1",
                    source_fund_name="BOS Reguler",
                    budget_id=NEW_BUDGET_ID,
                ),
                RekapPajak(
                    arkas_id="tax-old",
                    no_bukti="BPU-SAME",
                    jenis_pajak="PPN",
                    fiscal_year=2026,
                    source_fund_id="1",
                    source_fund_name="BOS Reguler",
                    budget_id=OLD_BUDGET_ID,
                ),
                RekapPajak(
                    arkas_id="tax-new",
                    no_bukti="BPU-SAME",
                    jenis_pajak="PPN",
                    fiscal_year=2026,
                    source_fund_id="1",
                    source_fund_name="BOS Reguler",
                    budget_id=NEW_BUDGET_ID,
                ),
                MasterKegiatanArkas(
                    fiscal_year=2026,
                    source_fund_id="1",
                    source_fund_name="BOS Reguler",
                    budget_id=OLD_BUDGET_ID,
                    kode_kegiatan="01",
                    nama_kegiatan="Kegiatan lama",
                ),
            ]
        )
        session.commit()

    engine.dispose()


def test_migration_backs_up_new_scope_and_reassigns_old_rows(tmp_path):
    db_path = tmp_path / "application.db"
    _create_database(db_path)

    migrations = migrate_duplicate_budget_scopes(db_path)

    assert len(migrations) == 1
    backups = list(tmp_path.glob("application.before_budget_id_migration_*.db"))
    assert len(backups) == 1
    assert migrate_duplicate_budget_scopes(db_path) == []
    assert len(list(tmp_path.glob("application.before_budget_id_migration_*.db"))) == 1

    engine = create_engine(f"sqlite:///{db_path}")
    with Session(engine) as session:
        assert session.scalar(select(RkasAnggaran).where(
            RkasAnggaran.budget_id == OLD_BUDGET_ID
        )) is None
        retained_context = session.scalar(select(RkasAnggaran))
        assert retained_context.budget_id == NEW_BUDGET_ID
        assert retained_context.revision == 102
        assert len(session.scalars(select(RkasItem)).all()) == 1
        assert len(session.scalars(select(DraftRkasItem)).all()) == 1

        transactions = session.scalars(select(Transaksi)).all()
        assert [(row.no_bukti, row.budget_id) for row in transactions] == [
            ("BPU-OLD", NEW_BUDGET_ID)
        ]
        receipts = session.scalars(select(Kwitansi)).all()
        assert [(row.nomor_kwitansi, row.budget_id) for row in receipts] == [
            ("KW-OLD", NEW_BUDGET_ID)
        ]
        taxes = session.scalars(select(RekapPajak)).all()
        assert [(row.arkas_id, row.budget_id) for row in taxes] == [
            ("tax-old", NEW_BUDGET_ID)
        ]
        activity = session.scalar(select(MasterKegiatanArkas))
        assert activity.budget_id == NEW_BUDGET_ID

    backup_engine = create_engine(f"sqlite:///{backups[0]}")
    with Session(backup_engine) as session:
        assert len(session.scalars(select(RkasAnggaran)).all()) == 2
        assert len(session.scalars(select(Transaksi)).all()) == 2
        assert len(session.scalars(select(RekapPajak)).all()) == 2


def test_migration_skips_contexts_with_different_pagu(tmp_path):
    db_path = tmp_path / "application.db"
    _create_database(db_path, same_pagu=False)

    assert migrate_duplicate_budget_scopes(db_path) == []
    assert list(tmp_path.glob("application.before_budget_id_migration_*.db")) == []

    engine = create_engine(f"sqlite:///{db_path}")
    with Session(engine) as session:
        contexts = session.scalars(
            select(RkasAnggaran).order_by(RkasAnggaran.revision)
        ).all()
        assert [context.budget_id for context in contexts] == [
            OLD_BUDGET_ID,
            NEW_BUDGET_ID,
        ]


def test_migration_rolls_back_if_reassignment_fails(tmp_path):
    db_path = tmp_path / "application.db"
    _create_database(db_path)
    with sqlite3.connect(db_path) as connection:
        connection.execute(
            """
            CREATE TRIGGER reject_budget_id_update
            BEFORE UPDATE OF budget_id ON transaksi
            WHEN NEW.budget_id = 'budget-new'
            BEGIN
                SELECT RAISE(ABORT, 'simulated update failure');
            END
            """
        )

    with pytest.raises(sqlite3.IntegrityError, match="simulated update failure"):
        migrate_duplicate_budget_scopes(db_path)

    backups = list(tmp_path.glob("application.before_budget_id_migration_*.db"))
    assert len(backups) == 1
    engine = create_engine(f"sqlite:///{db_path}")
    with Session(engine) as session:
        contexts = session.scalars(
            select(RkasAnggaran).order_by(RkasAnggaran.revision)
        ).all()
        assert [context.budget_id for context in contexts] == [
            OLD_BUDGET_ID,
            NEW_BUDGET_ID,
        ]
        assert {
            row.budget_id for row in session.scalars(select(Transaksi)).all()
        } == {OLD_BUDGET_ID, NEW_BUDGET_ID}


def test_encrypted_budget_migration_keeps_its_backup_encrypted(tmp_path):
    db_path = tmp_path / "application.db"
    _create_database(db_path)
    key = "c" * 64
    assert encrypt_database_file(db_path, key)

    results = migrate_duplicate_budget_scopes(db_path, database_key=key)

    assert len(results) == 1
    backups = list(tmp_path.glob("application.before_budget_id_migration_*.db"))
    assert len(backups) == 1
    assert backups[0].read_bytes()[:16] != b"SQLite format 3\x00"
    with closing(connect_database(db_path, key=key)) as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM transaksi WHERE budget_id = ?",
            (NEW_BUDGET_ID,),
        ).fetchone()[0] == 1
    with closing(connect_database(backups[0], key=key)) as connection:
        assert connection.execute("SELECT COUNT(*) FROM transaksi").fetchone()[0] == 2
