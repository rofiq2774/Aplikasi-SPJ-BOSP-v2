"""Hapus baris draft_rkas_item yang menyebabkan bug sinkronisasi (is_removed=1 atau baris sumber bervolume 0).

Penggunaan:
  Dry-run (hanya menampilkan daftar baris bermasalah):
    python backend/cleanup_buggy_draft_rkas.py
    python backend/cleanup_buggy_draft_rkas.py --installed

  Eksekusi hapus (otomatis membuat backup sebelum menghapus):
    python backend/cleanup_buggy_draft_rkas.py --apply
    python backend/cleanup_buggy_draft_rkas.py --installed --apply
"""

import argparse
import json
import os
import shutil
import sys
from datetime import datetime
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def parse_args():
    parser = argparse.ArgumentParser(
        description="Bersihkan baris draft_rkas_item yang terhapus (is_removed=1) atau terkorupsi bervolume 0."
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=None,
        help="Path manual ke file aplikasi_spj.db.",
    )
    parser.add_argument(
        "--installed",
        action="store_true",
        help="Gunakan database aplikasi terinstal di %%LOCALAPPDATA%%\\AplikasiSPJ\\aplikasi_spj.db.",
    )
    parser.add_argument(
        "--include-zero-volume",
        action="store_true",
        default=True,
        help="Sertakan baris sumber (source_item_id ada) yang seluruh volume bulanannya 0 (default: aktif).",
    )
    parser.add_argument(
        "--only-removed",
        action="store_true",
        help="Hanya hapus baris dengan is_removed = 1 (abaikan baris bervolume 0 yang is_removed = 0).",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Terapkan penghapusan ke database (tanpa flag ini hanya dry-run).",
    )
    parser.add_argument(
        "--key",
        type=str,
        default=None,
        help="Kunci enkripsi SQLCipher 64 karakter hex (opsional jika SPJ_DATABASE_KEY sudah diset).",
    )
    return parser.parse_args()


def resolve_db_path(args) -> Path:
    if args.db is not None:
        return args.db.expanduser().resolve()
    if args.installed:
        local_app_data = os.getenv("LOCALAPPDATA")
        if not local_app_data:
            raise RuntimeError("Environment variable LOCALAPPDATA tidak ditemukan.")
        return Path(local_app_data) / "AplikasiSPJ" / "aplikasi_spj.db"
    return BACKEND_DIR / "aplikasi_spj.db"


def total_monthly_volume(raw_volumes) -> float:
    if isinstance(raw_volumes, str):
        try:
            volumes = json.loads(raw_volumes)
        except json.JSONDecodeError:
            return 0.0
    elif isinstance(raw_volumes, list):
        volumes = raw_volumes
    else:
        return 0.0
    total = 0.0
    for val in volumes:
        try:
            total += float(val or 0)
        except (TypeError, ValueError):
            continue
    return total


def main():
    args = parse_args()
    if args.key:
        os.environ["SPJ_DATABASE_KEY"] = args.key.strip()
    try:
        from dotenv import load_dotenv

        load_dotenv(BACKEND_DIR / ".env")
        load_dotenv(BACKEND_DIR.parent / ".env")
    except ImportError:
        pass

    from database import connect_database

    db_path = resolve_db_path(args)
    if not db_path.exists():
        print(f"Database tidak ditemukan: {db_path}")
        return 1

    conn = connect_database(db_path)
    try:
        cursor = conn.cursor()
        rows = cursor.execute(
            """
            SELECT
                id,
                rkas_anggaran_id,
                source_item_id,
                activity_name,
                monthly_volumes,
                is_removed
            FROM draft_rkas_item
            ORDER BY rkas_anggaran_id, id
            """
        ).fetchall()

        target_rows = []
        for row in rows:
            is_removed = bool(row["is_removed"])
            has_source = bool(str(row["source_item_id"] or "").strip())
            vol_sum = total_monthly_volume(row["monthly_volumes"])
            is_zero_source = (not args.only_removed) and has_source and vol_sum <= 0
            if is_removed or is_zero_source:
                target_rows.append(
                    {
                        "id": row["id"],
                        "rkas_anggaran_id": row["rkas_anggaran_id"],
                        "source_item_id": row["source_item_id"],
                        "activity_name": row["activity_name"],
                        "is_removed": is_removed,
                        "volume_total": vol_sum,
                    }
                )

        print(f"Database: {db_path}")
        print(f"Total baris draft_rkas_item: {len(rows)}")
        print(f"Baris terdeteksi menyebabkan bug: {len(target_rows)}")

        if not target_rows:
            print("Tidak ada baris yang perlu dihapus.")
            return 0

        for item in target_rows:
            reason = "is_removed=1" if item["is_removed"] else "source_volume=0"
            print(
                f"  - id={item['id']} | anggaran_id={item['rkas_anggaran_id']} "
                f"| source_item_id={item['source_item_id']} | alasan={reason} "
                f"| kegiatan={item['activity_name']!r}"
            )

        if not args.apply:
            print("\nMode dry-run: tidak ada data yang diubah. Jalankan dengan --apply untuk menghapus.")
            return 0

        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_path = db_path.with_name(f"{db_path.stem}.before_draft_cleanup_{timestamp}{db_path.suffix}")
        conn.close()
        shutil.copy2(db_path, backup_path)
        print(f"\nBackup dibuat: {backup_path}")

        conn = connect_database(db_path)
        cursor = conn.cursor()
        target_ids = [(item["id"],) for item in target_rows]
        cursor.executemany("DELETE FROM draft_rkas_item WHERE id = ?", target_ids)
        conn.commit()
        print(f"Berhasil menghapus {len(target_ids)} baris dari draft_rkas_item.")
        print("Silakan buka Draft RKAS di aplikasi dan klik 'Simpan Draft' setelah baris RKAS muncul kembali.")
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
