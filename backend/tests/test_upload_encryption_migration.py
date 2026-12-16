import asyncio
import json

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from database import Base
from models import Kwitansi, PrivateUploadArchive


def test_legacy_uploads_move_into_encrypted_database(monkeypatch, tmp_path):
    import main

    upload_root = tmp_path / "uploads"
    referenced_file = upload_root / "kwitansi" / "1" / "proof.png"
    orphaned_file = upload_root / "kwitansi" / "1" / "orphan.png"
    referenced_file.parent.mkdir(parents=True)
    referenced_file.write_bytes(b"\x89PNG\r\n\x1a\nlegacy-proof")
    orphaned_file.write_bytes(b"orphaned-proof")

    database_path = tmp_path / "uploads.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{database_path.as_posix()}")
    maker = async_sessionmaker(
        engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    monkeypatch.setattr(main, "BASE_DIR", tmp_path)
    monkeypatch.setattr(main, "UPLOAD_DIR", upload_root)
    monkeypatch.setattr(main, "UPLOAD_KWITANSI_DIR", upload_root / "kwitansi")
    monkeypatch.setattr(main, "UPLOAD_LOGO_DIR", upload_root / "logos")
    monkeypatch.setattr(main, "AsyncSessionLocal", maker)

    async def migrate_and_check():
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with maker() as session:
            session.add(
                Kwitansi(
                    id=1,
                    nomor_kwitansi="MIGRATE-001",
                    no_bukti="BKT-MIGRATE-001",
                    tanggal="2026-01-01",
                    foto_bukti=json.dumps([{
                        "path": "uploads/kwitansi/1/proof.png",
                        "jenis": "barang",
                    }]),
                )
            )
            await session.commit()

        migrated_count = await main.migrate_legacy_uploads_to_database()
        async with maker() as session:
            kwitansi = await session.get(Kwitansi, 1)
            archive = await session.get(
                PrivateUploadArchive,
                "kwitansi/1/orphan.png",
            )
            photos = json.loads(kwitansi.foto_bukti)
            assert photos[0]["path"].startswith("data:image/png;base64,")
            assert archive.contents == b"orphaned-proof"
        await engine.dispose()
        return migrated_count

    assert asyncio.run(migrate_and_check()) == 2
    assert not referenced_file.exists()
    assert not orphaned_file.exists()
