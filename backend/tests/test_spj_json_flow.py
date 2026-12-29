# -*- coding: utf-8 -*-
"""Tes alur SPJ JSON-only (rendering PDF sepenuhnya di frontend).

Cakupan:
  1. GET /api/kwitansi/{id}/spj-data  -> 200, application/json, payload valid
     (schema_version, sections, identitas periode, BAST/RAB).
  2. ATURAN ANTI-KOP KWITANSI: tidak ada `kop` pada document/kwitansi dan
     `kop_wajib` harus False; BAST & RAB tetap membawa kop (aturan lama).
  3. Endpoint PDF legacy GET /api/kwitansi/{id}/pdf -> 410 Gone (bukan PDF).
  4. Tidak ada respons application/pdf pada alur unduh SPJ (content-type).

Semua DB memakai sqlite temporer di tmp_path — TIDAK menyentuh data produksi.
"""
import asyncio
import base64
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

import database  # noqa: E402  (patch engine/maker sebelum request dijalankan)


# 1x1 PNG merah (valid untuk pdfmake + cukup kecil untuk tes)
PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ"
    "AAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
LOGO_DATAURI = "data:image/png;base64," + base64.b64encode(PNG_1PX).decode()


@pytest.fixture()
def spj_client(tmp_path, monkeypatch):
    """TestClient dengan DB sqlite temporer terisi data contoh."""
    db_file = tmp_path / "test_aplikasi_spj.db"
    url = f"sqlite+aiosqlite:///{db_file.as_posix()}"

    engine = create_async_engine(url, future=True)
    maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    import main

    upload_dir = tmp_path / "uploads"
    monkeypatch.setattr(main, "BASE_DIR", tmp_path)
    monkeypatch.setattr(main, "DB_PATH", db_file)
    monkeypatch.setattr(main, "engine", engine)
    monkeypatch.setattr(main, "AsyncSessionLocal", maker)
    monkeypatch.setattr(main, "UPLOAD_DIR", upload_dir)
    monkeypatch.setattr(main, "UPLOAD_LOGO_DIR", upload_dir / "logos")
    monkeypatch.setattr(main, "UPLOAD_KWITANSI_DIR", upload_dir / "kwitansi")

    async def _get_db_override():
        async with maker() as session:
            yield session

    main.app.dependency_overrides[main.get_db] = _get_db_override
    # jangan jalankan startup penuh (alembic/create_all pada DB produksi)
    monkeypatch.setattr(main, "run_migrations", lambda force=False: None)
    monkeypatch.setattr(
        main,
        "migrate_duplicate_budget_scopes",
        lambda path, database_key=None: [],
    )

    from database import Base
    from models import (
        IdentitasPeriode,
        Kwitansi,
        MasterKegiatan,
        MasterRekeningBelanja,
        Transaksi,
    )

    async def setup():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with maker() as s:
            s.add(Kwitansi(
                nomor_kwitansi="001/KW/SPJ/XI/2026",
                no_bukti="BKT-001",
                kode_kegiatan="K-01",
                nama_kegiatan="Belanja ATK",
                tanggal="2026-11-05",
                thp="Tahap I",
                tahun="2026",
                jumlah=1500000.0,
                no_bast="BA/001/XI/2026",
                nama_toko="Toko Makmur",
                npwp_toko="01.234.567.8-901.000",
                alamat_toko="Jl. Merdeka 1",
                foto_bukti="[]",
            ))
            s.add(IdentitasPeriode(
                tanggal_awal="2026-01-01",
                tanggal_akhir=None,
                label="Periode 2026",
                is_active=True,
                nama_pemda="PEMDA CONTOH",
                nama_sekolah="SDN CONTOH 1",
                alamat_sekolah="Jl. Sekolah No. 2",
                tempat_surat="Jember",
                logo_pemda=LOGO_DATAURI,
                logo_sekolah=LOGO_DATAURI,
                nama_kepala_sekolah="Kepala Contoh",
                nip_kepala_sekolah="123456",
                nama_bendahara="Bendahara Contoh",
                nip_bendahara="234567",
                nama_pengurus_barang="Pengurus Contoh",
                nip_pengurus_barang="345678",
            ))
            s.add(MasterKegiatan(kode_kegiatan="K-01", nama_kegiatan="Belanja ATK"))
            s.add_all([
                MasterRekeningBelanja(
                    kode_rekening_belanja="5.2.1.01.01",
                    nama_rekening_belanja="Belanja Alat Tulis",
                ),
                MasterRekeningBelanja(
                    kode_rekening_belanja="5.2.1.02.01",
                    nama_rekening_belanja="Belanja Bahan",
                ),
            ])
            s.add(Transaksi(
                tanggal="2026-11-01",
                kode_kegiatan="K-01",
                kode_rekening="5.2.1.01.01",
                no_bukti="BKT-001",
                uraian="Pulpen 1 lusin",
                volume=10,
                satuan="lusin",
                harga_satuan=15000,
                penerimaan=0,
                pengeluaran=150000,
                saldo=0,
            ))
            await s.commit()

    loop = asyncio.new_event_loop()
    try:
        loop.run_until_complete(setup())
    finally:
        loop.close()

    from fastapi.testclient import TestClient

    with TestClient(
        main.app,
        headers={"Authorization": "Bearer test-api-token"},
    ) as c:
        c.test_session_maker = maker
        c.test_upload_dir = main.UPLOAD_KWITANSI_DIR
        yield c

    main.app.dependency_overrides.clear()


def test_api_requires_backend_bearer_token(spj_client):
    response = spj_client.get(
        "/api/kwitansi/1",
        headers={"Authorization": "Bearer invalid-token"},
    )
    assert response.status_code == 401
    assert spj_client.get("/health").status_code == 200


def test_cors_allows_electron_preflight_but_rejects_remote_origins(spj_client):
    preflight = spj_client.options(
        "/api/kwitansi/1",
        headers={
            "Origin": "null",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == "null"

    rejected = spj_client.options(
        "/api/kwitansi/1",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert rejected.status_code == 400


def test_manual_kwitansi_supports_account_code_per_detail_row(spj_client):
    payload = {
        "no_bukti": "BKT-MANUAL",
        "kode_kegiatan": "K-01",
        "tanggal": "2026-11-06",
        "uraian_json": json.dumps([
            {
                "nama_barang": "Pulpen",
                "kode_rekening": "5.2.1.01.01",
                "volume": 2,
                "satuan": "buah",
                "harga_satuan": 1000,
                "pengeluaran": 2000,
            },
            {
                "nama_barang": "Kertas",
                "kode_rekening": "5.2.1.02.01",
                "volume": 1,
                "satuan": "rim",
                "harga_satuan": 5000,
                "pengeluaran": 5000,
            },
        ]),
    }

    response = spj_client.post("/api/kwitansi/manual", data=payload)

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "success"

    from sqlalchemy import select
    from models import Transaksi

    async def get_saved_account_codes():
        async with spj_client.test_session_maker() as session:
            result = await session.execute(
                select(Transaksi.kode_rekening)
                .where(Transaksi.no_bukti == "BKT-MANUAL")
                .order_by(Transaksi.uraian)
            )
            return result.scalars().all()

    loop = asyncio.new_event_loop()
    try:
        saved_account_codes = loop.run_until_complete(get_saved_account_codes())
    finally:
        loop.close()

    assert saved_account_codes == ["5.2.1.02.01", "5.2.1.01.01"]


def test_manual_kwitansi_rejects_unknown_detail_account_code(spj_client):
    response = spj_client.post(
        "/api/kwitansi/manual",
        data={
            "no_bukti": "BKT-INVALID",
            "uraian_json": json.dumps([
                {
                    "nama_barang": "Pulpen",
                    "kode_rekening": "5.9.9.99.99",
                    "volume": 1,
                    "harga_satuan": 1000,
                    "pengeluaran": 1000,
                },
            ]),
        },
    )

    assert response.status_code == 400
    assert "Kode rekening tidak ditemukan" in response.json()["detail"]


def test_kwitansi_detail_prefills_receipt_from_transaction_and_scoped_taxes(spj_client):
    from models import Kwitansi, RekapPajak
    from sqlalchemy import select

    async def add_tax_rows():
        async with spj_client.test_session_maker() as session:
            kwitansi = await session.get(Kwitansi, 1)
            kwitansi.data_lampiran = json.dumps({
                "penerima_list": [{
                    "nama": "",
                    "npwp": "",
                    "honor": "",
                    "pph21": "0",
                    "pph23": "0",
                }],
            })
            session.add_all([
                RekapPajak(
                    tanggal="2026-11-05",
                    no_bukti="BKT-001",
                    uraian="Honor kegiatan",
                    jenis_pajak="PPh 21",
                    nominal_pajak=25000,
                ),
                RekapPajak(
                    tanggal="2026-11-05",
                    no_bukti="BKT-001",
                    uraian="Sewa",
                    jenis_pajak="PPh 23",
                    nominal_pajak=3000,
                ),
                RekapPajak(
                    tanggal="2026-11-05",
                    no_bukti="BKT-001",
                    uraian="PPh dari konteks lain",
                    jenis_pajak="PPh 21",
                    nominal_pajak=90000,
                    source_fund_id="other-fund",
                ),
            ])
            await session.commit()

    loop = asyncio.new_event_loop()
    try:
        loop.run_until_complete(add_tax_rows())
    finally:
        loop.close()

    response = spj_client.get("/api/kwitansi/1")
    assert response.status_code == 200, response.text
    recipient = response.json()["data"]["data_lampiran"]["penerima_list"][0]
    assert recipient["nama"] == "Toko Makmur"
    assert recipient["npwp"] == "01.234.567.8-901.000"
    assert recipient["honor"] == 1500000.0
    assert recipient["pph21"] == 25000
    assert recipient["pph23"] == 3000

    async def read_saved_lampiran():
        async with spj_client.test_session_maker() as session:
            result = await session.execute(
                select(Kwitansi.data_lampiran).where(Kwitansi.id == 1)
            )
            return result.scalar_one()

    loop = asyncio.new_event_loop()
    try:
        saved_lampiran = loop.run_until_complete(read_saved_lampiran())
    finally:
        loop.close()
    assert json.loads(saved_lampiran)["penerima_list"][0]["pph21"] == "0"
    assert json.loads(saved_lampiran)["penerima_list"][0]["pph23"] == "0"


def test_arkas_tax_sync_preserves_existing_taxes_in_keep_mode(spj_client):
    base_tax = {
        "tanggal": "2026-03-12",
        "no_bukti": "BPU-01",
        "uraian": "Belanja jasa pemeliharaan",
        "jenis_pajak": "PPh 23",
        "persentase_pajak": 2,
        "nominal_pajak": 20000,
        "nominal_wajib_disetor": 15000,
        "ntpn": "NTPN-2026",
        "source_fund_id": "1",
        "source_fund_name": "BOSP Reguler",
        "budget_id": "budget-1",
        "budget_name": "Anggaran 2026",
    }

    for year, arkas_id in ((2025, "arkas-tax-2025-1"), (2026, "arkas-tax-2026-1")):
        tax = {
            **base_tax,
            "arkas_id": arkas_id,
            "fiscal_year": year,
            "ntpn": f"NTPN-{year}",
        }
        taxes = [tax]
        if year == 2025:
            taxes.append(
                {
                    **tax,
                    "arkas_id": "arkas-tax-2025-2",
                    "jenis_pajak": "PPN",
                    "nominal_pajak": 10000,
                }
            )
        response = spj_client.post(
            "/api/transaksi/import-arkas",
            json={"mode": "keep", "transaksi": [], "pajak": taxes},
        )
        assert response.status_code == 200, response.text
        assert response.json()["saved_tax_count"] == len(taxes)

    repeated = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "keep",
            "transaksi": [],
            "pajak": [{
                **base_tax,
                "arkas_id": "arkas-tax-2025-1",
                "fiscal_year": 2025,
                "ntpn": "NTPN-2025",
            }],
        },
    )
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["saved_tax_count"] == 0

    response = spj_client.get(
        "/api/rekap-pajak",
        params={
            "fiscal_year": "2026",
            "source_fund_id": "1",
            "budget_id": "budget-1",
        },
    )

    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "success"
    assert len(result["data"]) == 1
    assert result["data"][0]["ntpn"] == "NTPN-2026"
    assert result["data"][0]["fiscal_year"] == 2026
    assert result["data"][0]["nominal_wajib_disetor"] == 0

    from sqlalchemy import select
    from models import RekapPajak

    async def get_saved_payable_amount():
        async with spj_client.test_session_maker() as session:
            saved = await session.execute(
                select(RekapPajak.nominal_wajib_disetor).where(
                    RekapPajak.arkas_id == "arkas-tax-2026-1"
                )
            )
            return saved.scalar_one()

    loop = asyncio.new_event_loop()
    try:
        assert loop.run_until_complete(get_saved_payable_amount()) == 0
    finally:
        loop.close()

    updated = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "keep",
            "transaksi": [],
            "pajak": [{
                **base_tax,
                "arkas_id": "arkas-tax-2026-1",
                "fiscal_year": 2026,
                "ntpn": "",
            }],
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["updated_tax_count"] == 0

    refreshed = spj_client.get(
        "/api/rekap-pajak",
        params={
            "fiscal_year": "2026",
            "source_fund_id": "1",
            "budget_id": "budget-1",
        },
    )
    assert refreshed.status_code == 200, refreshed.text
    refreshed_row = next(
        row for row in refreshed.json()["data"] if row["arkas_id"] == "arkas-tax-2026-1"
    )
    assert refreshed_row["ntpn"] == "NTPN-2026"
    assert refreshed_row["nominal_wajib_disetor"] == 0

    previous_year = spj_client.get(
        "/api/rekap-pajak",
        params={
            "fiscal_year": "2025",
            "source_fund_id": "1",
            "budget_id": "budget-1",
        },
    )
    assert previous_year.status_code == 200, previous_year.text
    assert len(previous_year.json()["data"]) == 2

    duplicate_type = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "keep",
            "transaksi": [],
            "pajak": [
                {
                    **base_tax,
                    "arkas_id": "arkas-tax-2026-duplicate-1",
                    "fiscal_year": 2026,
                    "no_bukti": "BPU-57",
                    "ntpn": "",
                },
                {
                    **base_tax,
                    "arkas_id": "arkas-tax-2026-duplicate-2",
                    "fiscal_year": 2026,
                    "no_bukti": "BPU-57",
                    "nominal_pajak": 5000,
                    "nominal_wajib_disetor": 3000,
                    "ntpn": "",
                },
            ],
        },
    )
    assert duplicate_type.status_code == 200, duplicate_type.text
    duplicate_rows = spj_client.get(
        "/api/rekap-pajak",
        params={
            "fiscal_year": "2026",
            "source_fund_id": "1",
            "budget_id": "budget-1",
        },
    ).json()["data"]
    duplicate_receipt_rows = [
        row for row in duplicate_rows if row["no_bukti"] == "BPU-57"
    ]
    assert len(duplicate_receipt_rows) == 1
    assert duplicate_receipt_rows[0]["nominal_pajak"] == 25000
    assert duplicate_receipt_rows[0]["nominal_wajib_disetor"] == 18000


def test_arkas_tax_sync_backfills_missing_ntpn_in_keep_mode(spj_client):
    tax = {
        "arkas_id": "arkas-tax-ntpn-backfill",
        "tanggal": "2026-03-12",
        "no_bukti": "BPU-NT-01",
        "uraian": "Belanja jasa pemeliharaan",
        "jenis_pajak": "PPh 23",
        "nominal_pajak": 20000,
        "nominal_wajib_disetor": 15000,
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "source_fund_name": "BOSP Reguler",
        "budget_id": "budget-1",
        "budget_name": "Anggaran 2026",
    }

    created = spj_client.post(
        "/api/transaksi/import-arkas",
        json={"mode": "keep", "transaksi": [], "pajak": [tax]},
    )
    assert created.status_code == 200, created.text
    assert created.json()["saved_tax_count"] == 1

    synced = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "keep",
            "transaksi": [],
            "pajak": [{**tax, "ntpn": "NTPN-ARKAS-001"}],
        },
    )
    assert synced.status_code == 200, synced.text
    assert synced.json()["updated_tax_count"] == 1

    result = spj_client.get(
        "/api/rekap-pajak",
        params={
            "fiscal_year": "2026",
            "source_fund_id": "1",
            "budget_id": "budget-1",
        },
    )
    assert result.status_code == 200, result.text
    row = next(
        item
        for item in result.json()["data"]
        if item["arkas_id"] == "arkas-tax-ntpn-backfill"
    )
    assert row["ntpn"] == "NTPN-ARKAS-001"
    assert row["nominal_wajib_disetor"] == 0


def test_rekap_pajak_filter_combines_budgets_without_deleting_rows(spj_client):
    from models import RekapPajak
    from sqlalchemy import select

    async def add_tax_rows():
        async with spj_client.test_session_maker() as session:
            session.add_all(
                [
                    RekapPajak(
                        tanggal="2026-03-12",
                        no_bukti="BPU-ALIAS-1",
                        jenis_pajak="PPh 21",
                        nominal_pajak=1000,
                        fiscal_year=2026,
                        source_fund_id="1",
                        source_fund_name="BOS Reguler",
                        budget_id="budget-old",
                    ),
                    RekapPajak(
                        tanggal="2026-03-12",
                        no_bukti="BPU-ALIAS-2",
                        jenis_pajak="PPh 21",
                        nominal_pajak=2000,
                        fiscal_year=2026,
                        source_fund_id="1",
                        source_fund_name="BOS Reguler",
                        budget_id="budget-new",
                    ),
                    RekapPajak(
                        tanggal="2026-03-12",
                        no_bukti="BPU-OTHER-YEAR",
                        jenis_pajak="PPh 21",
                        nominal_pajak=3000,
                        fiscal_year=2025,
                        source_fund_id="new-id",
                        source_fund_name="BOS Reguler",
                    ),
                    RekapPajak(
                        tanggal="2026-03-12",
                        no_bukti="BPU-OTHER-FUND",
                        jenis_pajak="PPh 21",
                        nominal_pajak=4000,
                        fiscal_year=2026,
                        source_fund_id="1005",
                        source_fund_name="BOS Reguler",
                    ),
                ]
            )
            await session.commit()

    loop = asyncio.new_event_loop()
    try:
        loop.run_until_complete(add_tax_rows())
    finally:
        loop.close()

    response = spj_client.get(
        "/api/rekap-pajak",
        params={"fiscal_year": "2026", "source_fund_id": "1"},
    )
    assert response.status_code == 200, response.text
    assert {row["no_bukti"] for row in response.json()["data"]} == {
        "BPU-ALIAS-1",
        "BPU-ALIAS-2",
    }

    async def count_saved_rows():
        async with spj_client.test_session_maker() as session:
            result = await session.execute(select(RekapPajak))
            return len(result.scalars().all())

    count_loop = asyncio.new_event_loop()
    try:
        assert count_loop.run_until_complete(count_saved_rows()) == 4
    finally:
        count_loop.close()


def test_spj_data_returns_json_and_valid_payload(spj_client):
    res = spj_client.get("/api/kwitansi/1/spj-data")
    assert res.status_code == 200, res.text
    assert "application/json" in res.headers["content-type"]
    body = res.json()
    assert body["status"] == "success"
    data = body["data"]
    assert data["schema_version"] == 1
    assert data["sections"]["kwitansi"]["status"] == "included"
    assert data["sections"]["bast"]["status"] == "included"
    assert data["sections"]["rab"]["status"] == "skip"
    # identitas dipilih per periode
    assert data["identitas"]["label"] == "Periode 2026"
    assert data["kwitansi"]["jumlah"] == 1500000.0
    assert data["kwitansi"]["terbilang"]
    # URI logo harus data: (bukan path lokal D:\...)
    assert data["bast"]["kop"]["logo_pemda"].startswith("data:image/")
    assert "\\" not in data["bast"]["kop"]["logo_pemda"]


def test_update_kwitansi_persists_purchase_type_and_dynamic_form_data(spj_client):
    payload = {
        "nama_kegiatan": "Perjalanan dinas",
        "no_bast": "BA/001",
        "tanggal_nota": "05-11-2026",
        "nama_toko": "Penyedia",
        "npwp_toko": "01.111.222.3-444.000",
        "alamat_toko": "Jl. Penyedia",
        "no_telp_toko": "08123456789",
        "no_nota": "NOTA-PENYEDIA",
        "jenis_belanja": "perjalanan_dinas",
        "data_lampiran": {
            "sppd_nomor": "SPPD/001",
            "sppd_petugas": "Nama Petugas",
            "sppd_tujuan": "Banyuwangi",
            "surat_tugas_nomor": "094/123/2026",
            "surat_tugas_tanggal": "2026-11-03",
            "surat_tugas_dasar": "Surat undangan kegiatan",
            "surat_tugas_petugas": "Nama yang ditugaskan",
            "surat_tugas_nip": "198001012010011001",
            "surat_tugas_pangkat_golongan": "Penata, III/c",
            "surat_tugas_jabatan": "Guru",
            "surat_tugas_tujuan": "Mengikuti kegiatan di Jember",
        },
        "uraian": [{
            "nama_barang": "Transport",
            "volume": 1,
            "satuan": "paket",
            "harga_satuan": 150000,
        }],
    }
    update = spj_client.post("/api/kwitansi/1/update-detail", json=payload)
    assert update.status_code == 200, update.text

    detail = spj_client.get("/api/kwitansi/1").json()["data"]
    assert detail["jenis_belanja"] == "perjalanan_dinas"
    assert detail["data_lampiran"]["sppd_nomor"] == "SPPD/001"
    assert detail["data_lampiran"]["surat_tugas_nomor"] == "094/123/2026"
    assert detail["data_lampiran"]["surat_tugas_tanggal"] == "2026-11-03"
    assert detail["data_lampiran"]["surat_tugas_dasar"] == "Surat undangan kegiatan"
    assert detail["data_lampiran"]["surat_tugas_petugas"] == "Nama yang ditugaskan"
    assert detail["data_lampiran"]["surat_tugas_tujuan"] == "Mengikuti kegiatan di Jember"
    assert detail["tanggal_nota"] == "2026-11-05"

    bku_response = spj_client.get("/api/transaksi", params={"no_bukti": "BKT-001"})
    assert bku_response.status_code == 200
    bku_row = bku_response.json()["data"][0]
    assert bku_row["nama_toko"] == "Penyedia"
    assert bku_row["npwp_toko"] == "01.111.222.3-444.000"
    assert bku_row["alamat_toko"] == "Jl. Penyedia"
    assert bku_row["no_telp_toko"] == "08123456789"
    assert bku_row["no_nota"] == "NOTA-PENYEDIA"
    assert bku_row["tanggal_nota"] == "2026-11-05"

    invalid_date_payload = {**payload, "tanggal_nota": "tanggal-salah"}
    invalid_date = spj_client.post(
        "/api/kwitansi/1/update-detail", json=invalid_date_payload
    )
    assert invalid_date.status_code == 400
    assert "YYYY-MM-DD" in invalid_date.json()["detail"]


    spj_data = spj_client.get("/api/kwitansi/1/spj-data").json()["data"]
    assert spj_data["jenis_belanja"] == "perjalanan_dinas"
    assert spj_data["data_lampiran"]["sppd_tujuan"] == "Banyuwangi"
    assert spj_data["data_lampiran"]["surat_tugas_nomor"] == "094/123/2026"
    assert spj_data["data_lampiran"]["surat_tugas_tanggal"] == "2026-11-03"
    assert spj_data["data_lampiran"]["surat_tugas_dasar"] == "Surat undangan kegiatan"
    assert spj_data["data_lampiran"]["surat_tugas_petugas"] == "Nama yang ditugaskan"
    assert spj_data["data_lampiran"]["surat_tugas_tujuan"] == "Mengikuti kegiatan di Jember"
    assert spj_data["sections"]["bast"]["status"] == "skip"
    assert spj_data["sections"]["rab"]["status"] == "skip"

    payload["jenis_belanja"] = "jasa_tukang"
    update = spj_client.post("/api/kwitansi/1/update-detail", json=payload)
    assert update.status_code == 200, update.text
    spj_data = spj_client.get("/api/kwitansi/1/spj-data").json()["data"]
    assert spj_data["sections"]["bast"]["status"] == "skip"
    assert spj_data["sections"]["rab"]["status"] == "included"
    assert spj_data["rab"] is not None

    payload["jenis_belanja"] = "fotokopi"
    update = spj_client.post("/api/kwitansi/1/update-detail", json=payload)
    assert update.status_code == 200, update.text
    spj_data = spj_client.get("/api/kwitansi/1/spj-data").json()["data"]
    assert spj_data["sections"]["bast"]["status"] == "included"
    assert spj_data["sections"]["rab"]["status"] == "skip"


def test_update_kwitansi_accepts_biaya_registrasi(spj_client):
    response = spj_client.post(
        "/api/kwitansi/1/update-detail",
        json={
            "nama_kegiatan": "Biaya Registrasi",
            "tanggal_nota": "2026-11-05",
            "jenis_belanja": "biaya_registrasi",
            "data_lampiran": {},
            "uraian": [{
                "nama_barang": "Biaya pendaftaran",
                "volume": 1,
                "satuan": "paket",
                "harga_satuan": 150000,
            }],
        },
    )

    assert response.status_code == 200, response.text
    detail = spj_client.get("/api/kwitansi/1").json()["data"]
    assert detail["jenis_belanja"] == "biaya_registrasi"


def test_sewa_type_and_vehicle_stnk_photo_are_persisted(spj_client):
    """Pastikan isian sewa dan kategori foto kendaraan/STNK tersimpan dan terbaca."""
    update_response = spj_client.post(
        "/api/kwitansi/1/update-detail",
        json={
            "nama_kegiatan": "Sewa kendaraan",
            "tanggal_nota": "2026-11-05",
            "jenis_belanja": "sewa",
            "data_lampiran": {
                "penerima_list": [{
                    "nama": "Pemilik Kendaraan",
                    "jabatan": "Pemilik",
                    "honor": 150000,
                    "pph23": 3450,
                }],
            },
            "uraian": [{
                "nama_barang": "Sewa kendaraan",
                "volume": 1,
                "satuan": "hari",
                "harga_satuan": 150000,
            }],
        },
    )
    assert update_response.status_code == 200, update_response.text

    upload_response = spj_client.post(
        "/api/kwitansi/1/upload-foto",
        files=[("files", ("kendaraan.png", b"test-image", "image/png"))],
        data={"jenis_foto": "kendaraan_stnk"},
    )
    assert upload_response.status_code == 200, upload_response.text

    detail = spj_client.get("/api/kwitansi/1").json()["data"]
    assert detail["jenis_belanja"] == "sewa"
    assert detail["data_lampiran"]["penerima_list"][0]["nama"] == "Pemilik Kendaraan"
    assert detail["data_lampiran"]["penerima_list"][0]["pph23"] == 3450
    assert len(detail["foto_bukti"]["kendaraan_stnk"]) == 1

    spj_data = spj_client.get("/api/kwitansi/1/spj-data").json()["data"]
    assert spj_data["jenis_belanja"] == "sewa"
    assert spj_data["data_lampiran"]["penerima_list"][0]["nama"] == "Pemilik Kendaraan"
    assert spj_data["data_lampiran"]["penerima_list"][0]["pph23"] == 3450
    assert spj_data["sections"]["bast"]["status"] == "skip"
    assert spj_data["sections"]["rab"]["status"] == "skip"
    assert spj_data["lampiran_foto"]["kendaraan_stnk"]
    stored_photo = spj_data["lampiran_foto"]["kendaraan_stnk"][0]
    assert stored_photo["path"].startswith("data:image/png;base64,")
    assert list((spj_client.test_upload_dir / "1").iterdir()) == []

    delete_response = spj_client.delete("/api/kwitansi/1/foto/0")
    assert delete_response.status_code == 200


def test_kwitansi_section_has_no_kop_metadata(spj_client):
    """Aturan produk: metadata kop tidak boleh mengalir ke bagian kwitansi."""
    data = spj_client.get("/api/kwitansi/1/spj-data").json()["data"]
    assert "kop" not in data["kwitansi"]
    assert "kop" not in data["document"]
    assert data["document"]["kop_wajib"] is False
    # BAST may carry a kop; RAB is excluded for Pembelanjaan Umum.
    assert data["bast"]["kop"]["baris2"] == "SDN CONTOH 1"
    assert data["rab"] is None


def test_legacy_pdf_endpoint_is_gone(spj_client):
    res = spj_client.get("/api/kwitansi/1/pdf")
    assert res.status_code == 410
    assert "application/pdf" not in (res.headers.get("content-type") or "")
    assert "spj-data" in res.json()["detail"]


def test_spj_data_missing_kwitansi_404(spj_client):
    res = spj_client.get("/api/kwitansi/999/spj-data")
    assert res.status_code == 404


def test_generate_ai_image_uses_huggingface_router(spj_client, monkeypatch, tmp_path):
    from io import BytesIO
    import random

    import httpx
    import main

    image = main.Image.frombytes(
        "RGB",
        (128, 128),
        random.Random(42).randbytes(128 * 128 * 3),
    )
    image_buffer = BytesIO()
    image.save(image_buffer, format="PNG")
    image_base64 = base64.b64encode(image_buffer.getvalue()).decode("ascii")

    class HuggingFaceClient:
        request = None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            self.request = (url, kwargs)
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                headers={"content-type": "application/json"},
                json={"data": [{"b64_json": image_base64}]},
            )

    hf_client = HuggingFaceClient()
    monkeypatch.setenv("HUGGINGFACE_TOKEN", "test-token")
    monkeypatch.setattr(main, "UPLOAD_KWITANSI_DIR", tmp_path)
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda: hf_client)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "orientation": "landscape",
            "provider": "huggingface",
            "api_key": "test-token",
        },
    )

    assert res.status_code == 200, res.text
    assert hf_client.request is not None
    url, options = hf_client.request
    assert url == "https://router.huggingface.co/nscale/v1/images/generations"
    assert options["headers"]["Authorization"] == "Bearer test-token"
    assert options["json"]["model"] == "black-forest-labs/FLUX.1-schnell"
    assert options["json"]["size"] == "640x480"
    saved_image = res.json()["data"]["path"]
    assert saved_image.startswith("data:image/jpeg;base64,")
    assert base64.b64decode(saved_image.split(",", 1)[1]).startswith(b"\xff\xd8")
    assert list((tmp_path / "1").iterdir()) == []


def test_generate_ai_image_reports_huggingface_dns_failure(spj_client, monkeypatch):
    import httpx
    import main

    class HuggingFaceUnavailable:
        calls = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            self.calls += 1
            raise httpx.ConnectError(
                "[Errno 11001] getaddrinfo failed",
                request=httpx.Request("POST", url),
            )

    async def skip_delay(_seconds):
        return None

    unavailable = HuggingFaceUnavailable()
    monkeypatch.setenv("HUGGINGFACE_TOKEN", "test-token")
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda: unavailable)
    monkeypatch.setattr(main.asyncio, "sleep", skip_delay)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "huggingface",
            "api_key": "test-token",
        },
    )

    assert res.status_code == 503
    assert "Periksa koneksi internet dan DNS" in res.json()["detail"]
    assert "Internal Server Error" not in res.json()["detail"]
    assert unavailable.calls == 3


def test_generate_ai_image_reports_huggingface_billing_error(spj_client, monkeypatch):
    import httpx
    import main

    class HuggingFaceBillingRequired:
        calls = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            self.calls += 1
            return httpx.Response(
                402,
                request=httpx.Request("POST", url),
                json={"error": "Payment required"},
            )

    provider = HuggingFaceBillingRequired()
    monkeypatch.setenv("HUGGINGFACE_TOKEN", "test-token")
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda: provider)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "huggingface",
            "api_key": "test-token",
        },
    )

    assert res.status_code == 402
    assert "billing" in res.json()["detail"].lower()
    assert "budget API key" in res.json()["detail"]
    assert provider.calls == 1


def test_generate_ai_image_uses_pollinations_secret_key(spj_client, monkeypatch, tmp_path):
    from io import BytesIO
    import random

    import httpx
    import main

    image = main.Image.frombytes(
        "RGB",
        (128, 128),
        random.Random(13).randbytes(128 * 128 * 3),
    )
    image_buffer = BytesIO()
    image.save(image_buffer, format="PNG")

    class PollinationsClient:
        request = None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, **kwargs):
            self.request = (url, kwargs)
            return httpx.Response(
                200,
                request=httpx.Request("GET", url),
                headers={"content-type": "image/png"},
                content=image_buffer.getvalue(),
            )

    pollinations = PollinationsClient()
    monkeypatch.delenv("POLLINATIONS_API_KEY", raising=False)
    monkeypatch.setattr(main, "UPLOAD_KWITANSI_DIR", tmp_path)
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda: pollinations)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "pollinations",
            "model": "flux",
            "api_key": "sk_test-secret",
        },
    )

    assert res.status_code == 200, res.text
    assert pollinations.request is not None
    url, options = pollinations.request
    assert url.startswith("https://gen.pollinations.ai/image/")
    assert options["params"]["model"] == "flux"
    assert options["headers"]["Authorization"].startswith("Bearer ")


@pytest.mark.parametrize(
    ("api_key", "message"),
    [
        ("", "memerlukan secret API key berawalan sk_"),
        ("pk_test-app-key", "App Key Pollinations"),
    ],
)
def test_generate_ai_image_rejects_missing_or_app_pollinations_key(
    spj_client, monkeypatch, api_key, message
):
    monkeypatch.delenv("POLLINATIONS_API_KEY", raising=False)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "pollinations",
            "api_key": api_key,
        },
    )

    assert res.status_code == 400
    assert message in res.json()["detail"]


@pytest.mark.parametrize("status_code", [401, 403])
def test_generate_ai_image_explains_pollinations_auth_error(
    spj_client, monkeypatch, status_code
):
    import httpx
    import main

    class PollinationsAuthError:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, **kwargs):
            return httpx.Response(
                status_code,
                request=httpx.Request("GET", url),
                json={"error": {"message": "API key does not have permission."}},
            )

    monkeypatch.setattr(main.httpx, "AsyncClient", PollinationsAuthError)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "pollinations",
            "api_key": "sk_test-secret",
        },
    )

    assert res.status_code == 502
    assert "secret key Pollinations berawalan sk_" in res.json()["detail"]
    assert "permission" in res.json()["detail"]


@pytest.mark.parametrize(
    ("provider", "expected_url", "expected_model"),
    [
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/interactions",
            "gemini-nano-banana-2.1",
        ),
        (
            "openai",
            "https://api.openai.com/v1/images/generations",
            "gpt-image-2.5-flare",
        ),
    ],
)
def test_generate_ai_image_uses_native_image_providers(
    spj_client, monkeypatch, tmp_path, provider, expected_url, expected_model
):
    from io import BytesIO
    import random

    import httpx
    import main

    image = main.Image.frombytes(
        "RGB",
        (128, 128),
        random.Random(23).randbytes(128 * 128 * 3),
    )
    image_buffer = BytesIO()
    image.save(image_buffer, format="PNG")
    image_base64 = base64.b64encode(image_buffer.getvalue()).decode("ascii")

    class NativeImageClient:
        request = None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            self.request = (url, kwargs)
            response_data = (
                {"output_image": {"data": image_base64}}
                if provider == "gemini"
                else {"data": [{"b64_json": image_base64}]}
            )
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                headers={"content-type": "application/json"},
                json=response_data,
            )

    native_client = NativeImageClient()
    monkeypatch.setattr(main, "UPLOAD_KWITANSI_DIR", tmp_path)
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda: native_client)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "orientation": "portrait",
            "provider": provider,
            "api_key": "test-provider-key",
        },
    )

    assert res.status_code == 200, res.text
    assert native_client.request is not None
    url, options = native_client.request
    assert url == expected_url
    assert options["json"]["model"] == expected_model
    if provider == "gemini":
        assert options["headers"]["x-goog-api-key"] == "test-provider-key"
        assert options["json"]["input"]
    else:
        assert options["headers"]["Authorization"].endswith("test-provider-key")
        assert options["json"]["size"] == "1024x1536"
        assert options["json"]["output_format"] == "png"


def test_generate_ai_image_explains_gemini_rate_limit(spj_client, monkeypatch):
    import httpx
    import main

    class GeminiRateLimited:
        calls = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            self.calls += 1
            return httpx.Response(
                429,
                request=httpx.Request("POST", url),
                json={
                    "error": {
                        "code": 429,
                        "message": "Quota exceeded for metric images_per_minute.",
                        "status": "RESOURCE_EXHAUSTED",
                    }
                },
            )

    provider = GeminiRateLimited()
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda: provider)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "gemini",
            "api_key": "test-provider-key",
        },
    )

    assert res.status_code == 429
    assert "kuota RPM/IPM/RPD" in res.json()["detail"]
    assert "images_per_minute" in res.json()["detail"]
    assert provider.calls == 1


def test_generate_ai_image_uses_custom_openai_compatible_endpoint(
    spj_client, monkeypatch, tmp_path
):
    from io import BytesIO
    import random

    import httpx
    import main

    image = main.Image.frombytes(
        "RGB",
        (128, 128),
        random.Random(7).randbytes(128 * 128 * 3),
    )
    image_buffer = BytesIO()
    image.save(image_buffer, format="PNG")
    image_base64 = base64.b64encode(image_buffer.getvalue()).decode("ascii")

    class CustomProviderClient:
        request = None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, **kwargs):
            self.request = (url, kwargs)
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                headers={"content-type": "application/json"},
                json={"data": [{"b64_json": image_base64}]},
            )

    custom_client = CustomProviderClient()
    monkeypatch.setattr(main, "UPLOAD_KWITANSI_DIR", tmp_path)
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda: custom_client)

    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "custom",
            "model": "image-model",
            "api_key": "custom-test-token",
            "api_endpoint": "https://images.example.test/v1/images/generations",
        },
    )

    assert res.status_code == 200, res.text
    assert custom_client.request is not None
    url, options = custom_client.request
    assert url == "https://images.example.test/v1/images/generations"
    assert options["headers"]["Authorization"] == "Bearer custom-test-token"
    assert options["json"]["model"] == "image-model"
    assert options["json"]["size"] == "640x480"


def test_generate_ai_image_rejects_non_local_http_custom_endpoint(spj_client):
    res = spj_client.post(
        "/api/kwitansi/1/generate-ai-image",
        json={
            "prompt_items": "Pulpen",
            "jenis_foto": "barang",
            "provider": "custom",
            "api_key": "test-token",
            "api_endpoint": "http://images.example.test/v1/images/generations",
        },
    )

    assert res.status_code == 400
    assert "HTTPS" in res.json()["detail"]


def test_no_pdf_media_type_anywhere_in_spj_flow(spj_client):
    """Alur SPJ baru tidak pernah menghasilkan/mengirim PDF dari backend."""
    res = spj_client.get("/api/kwitansi/1/spj-data")
    ct = res.headers.get("content-type", "")
    assert "pdf" not in ct.lower()
    # payload harus serializable sebagai JSON murni
    json.loads(res.text)


# ---------------------------------------------------------------------------
# Regresi zona waktu (error produksi Windows, lihat backend/app.log):
#   GET /api/kwitansi/{id}/spj-data -> 500 "No time zone found with key
#   Asia/Jakarta" karena runtime tidak punya database TZ IANA.
# ---------------------------------------------------------------------------
def test_zone_survives_without_system_tzdb(tmp_path):
    """Simulasi Windows TANPA database TZ sistem dan TANPA tzdata terpasang.

    Dijalankan pada interpreter Python bersih (subprocess) karena state
    TZPATH/provisioning zoneinfo bersifat per-proses:
      - env TZPATH=<dir kosong>  -> mematikan provisioning PEP 653 paket tzdata
        (persis kondisi user Windows di backend/app.log),
      - zoneinfo.reset_tzpath([kosong]) -> tidak ada database zona sistem,
      - direct ZoneInfo("Asia/Jakarta") -> WAJIB gagal (bukti reproduksi bug),
      - dengan sys.frozen + _MEIPASS berisi tzdata/zoneinfo hasil kemasan
        main.spec -> _zone_wib() harus menemukan WIB ASLI (+07:00).
    """
    empty = tmp_path / "no_zoneinfo"
    empty.mkdir()
    meipass = tmp_path / "_MEIPASS"
    (meipass / "tzdata" / "zoneinfo" / "Asia").mkdir(parents=True)
    import tzdata as _tzpkg
    src_jkt = Path(_tzpkg.__file__).parent / "zoneinfo" / "Asia" / "Jakarta"
    (meipass / "tzdata" / "zoneinfo" / "Asia" / "Jakarta").write_bytes(src_jkt.read_bytes())

    helper_code = r'''
import os, sys
sys.path.insert(0, os.environ["BACKEND_DIR"])
# HANYA menimpa loader Python murni (fallback saat modul C _zoneinfo tidak ada);
# sumber TZ sistem & provisioning PEP 653 dinonaktifkan secara terkendali.
import zoneinfo._tzpath as _tzp
_orig_find = _tzp.find_tzfile
_tzp.find_tzfile = lambda key: None             # simulasi Windows tanpa TZDB sistem
import zoneinfo._zoneinfo as _zimod
_zimod.get_tz_search_paths = lambda: set()      # simulasi tzdata TIDAK terpasang
try:                                            # paksa pakai loader Python murni
    import _zoneinfo as _czi; _czi.ZoneInfo = None
except Exception:
    pass
import zoneinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
_direct_zoneinfo = zoneinfo.ZoneInfo
def _forced_missing(key):
    raise ZoneInfoNotFoundError(key)
zoneinfo.ZoneInfo = _forced_missing
try:
    zoneinfo.ZoneInfo("Asia/Jakarta")
    print("direct=FOUND")
except ZoneInfoNotFoundError:
    print("direct=NOTFOUND")
if os.environ.get("SIM_FROZEN") == "1":
    sys.frozen = True
    sys._MEIPASS = os.environ["MEIPASS"]
    zoneinfo.ZoneInfo = _direct_zoneinfo
    def _find_from_meipass(key):
        p = os.path.join(os.environ["MEIPASS"], "tzdata", "zoneinfo", *key.split("/"))
        return p if os.path.isfile(p) else None
    _tzp.find_tzfile = _find_from_meipass       # setara hasil kemasan main.spec
import main
try:
    from datetime import datetime
    tz = main._zone_wib()
    ts = main._waktu_terbit_iso()
    print(f"zone={datetime.now(tz).utcoffset()} ts={ts}")
except Exception as e:
    print(f"error={type(e).__name__}: {e}")
'''

    def run(sim_frozen):
        env = dict(os.environ)
        env.update({
            "BACKEND_DIR": str(BACKEND_DIR),
            "EMPTY_TZPATH": str(empty),
            "PYTHONDONTWRITEBYTECODE": "1",
        })
        if sim_frozen:
            env["SIM_FROZEN"] = "1"
            env["MEIPASS"] = str(meipass)
            env["LOCALAPPDATA"] = str(tmp_path / "frozen-localappdata")
            env["SPJ_DATABASE_KEY"] = "0" * 64
        else:
            env.pop("SIM_FROZEN", None)
        p = subprocess.run([sys.executable, "-c", helper_code],
                           capture_output=True, text=True, env=env, timeout=180)
        return p.stdout + p.stderr

    out_plain = run(False)
    # Kondisi rusak seperti app.log: tanpa sumber TZ apa pun, lookup gagal...
    assert "direct=NOTFOUND" in out_plain, out_plain
    # ...dan _zone_wib memberi ERROR JELAS, bukan waktu salah.
    assert "error=RuntimeError" in out_plain and "Asia/Jakarta" in out_plain, out_plain

    out_frozen = run(True)
    # Build main.spec (tzdata terkemas + frozen marker) memulihkan WIB asli.
    assert "direct=NOTFOUND" in out_frozen, out_frozen
    assert "zone=7:00:00" in out_frozen, out_frozen
    assert "+07:00" in out_frozen, out_frozen


def test_generated_at_from_production_endpoint(spj_client):
    """Endpoint nyata: generated_at ber-offset +07:00 (diuji juga di atas via
    test_generated_at_offset_wib; ini menegaskan bentuk string ISO penuh)."""
    data = spj_client.get("/api/kwitansi/1/spj-data").json()["data"]
    ts = data["document"]["generated_at"]
    dt = datetime.fromisoformat(ts)
    assert dt.utcoffset() == timedelta(hours=7)


def test_arkas_activity_sync_updates_and_preserves_local_references(spj_client):
    async def add_local_only_activity():
        from models import MasterKegiatan

        async with spj_client.test_session_maker() as session:
            session.add(
                MasterKegiatan(
                    kode_kegiatan="LOCAL-ONLY",
                    nama_kegiatan="Kegiatan lokal",
                )
            )
            await session.commit()

    asyncio.run(add_local_only_activity())
    response = spj_client.post(
        "/api/master-kegiatan/sync-arkas",
        json={
            "data": [
                {"kode_kegiatan": "K-01", "nama_kegiatan": "Kegiatan ARKAS terbaru"},
                {"kode_kegiatan": "K-02", "nama_kegiatan": "Kegiatan baru"},
                {"kode_kegiatan": "K-02", "nama_kegiatan": "Kegiatan baru"},
            ]
        },
    )

    assert response.status_code == 200
    assert response.json()["created_count"] == 1
    assert response.json()["updated_count"] == 1
    assert response.json()["total"] == 2
    rows = spj_client.get("/api/master-kegiatan").json()["data"]
    activities = {item["kode_kegiatan"]: item["nama_kegiatan"] for item in rows}
    assert activities["K-01"] == "Kegiatan ARKAS terbaru"
    assert activities["K-02"] == "Kegiatan baru"
    assert activities["LOCAL-ONLY"] == "Kegiatan lokal"


def test_rekap_transaksi_filters_by_fiscal_year_and_source_fund(spj_client):
    from models import Kwitansi, Transaksi

    async def add_scoped_transactions():
        async with spj_client.test_session_maker() as session:
            receipt = Kwitansi(
                nomor_kwitansi="001/KW/SPJ/VI/2025",
                no_bukti="BPU104",
                kode_kegiatan="K-01",
                nama_kegiatan="Belanja BOS",
                tanggal="30/06/2025",
                thp="THP II",
                tahun="2025",
                fiscal_year=2025,
                source_fund_id="BOS",
                jumlah=110,
                foto_bukti="[]",
            )
            october_receipt = Kwitansi(
                nomor_kwitansi="002/KW/SPJ/VII/2025",
                no_bukti="BPU63",
                kode_kegiatan="K-01",
                nama_kegiatan="Belanja BOS Oktober",
                tanggal="01-07-2025",
                thp="Tahap I",
                tahun="2025",
                fiscal_year=2025,
                source_fund_id="BOS",
                jumlah=50,
                foto_bukti="[]",
            )
            session.add_all([receipt, october_receipt])
            session.add_all([
                Transaksi(
                    tanggal="30/06/2025",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BPU104",
                    fiscal_year=2025,
                    source_fund_id="BOS",
                    pengeluaran=110,
                ),
                Transaksi(
                    tanggal="01-07-2025",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BPU63",
                    fiscal_year=2025,
                    source_fund_id="BOS",
                    pengeluaran=50,
                ),
                Transaksi(
                    tanggal="2025-11-01",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BKT-2025-DAK",
                    fiscal_year=2025,
                    source_fund_id="DAK",
                    pengeluaran=220,
                ),
            ])
            await session.commit()
            return receipt.id, october_receipt.id

    receipt_ids = asyncio.run(add_scoped_transactions())
    response = spj_client.get(
        "/api/rekap-transaksi?fiscal_year=2025&source_fund_id=BOS&thp=1&details=1"
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert sum(group["total_pengeluaran"] for group in data) == 110
    assert {
        item["no_bukti"]
        for group in data
        for item in group["items"]
    } == {"BPU104"}
    bos_group = next(group for group in data if group["total_pengeluaran"] == 110)
    assert bos_group["kwitansi_ids"] == [receipt_ids[0]]
    assert len(bos_group["transaksi_ids"]) == 1

    stage_two_response = spj_client.get(
        "/api/rekap-transaksi?fiscal_year=2025&source_fund_id=BOS&thp=2&details=1"
    )
    assert stage_two_response.status_code == 200
    stage_two_data = stage_two_response.json()["data"]
    assert sum(group["total_pengeluaran"] for group in stage_two_data) == 50
    assert [
        item["no_bukti"]
        for group in stage_two_data
        for item in group["items"]
    ] == ["BPU63"]
    assert stage_two_data[0]["kwitansi_ids"] == [receipt_ids[1]]

    all_stages_response = spj_client.get(
        "/api/rekap-transaksi?fiscal_year=2025&source_fund_id=BOS&details=1"
    )
    assert all_stages_response.status_code == 200
    all_stages_group = all_stages_response.json()["data"][0]
    assert [item["no_bukti"] for item in all_stages_group["items"]] == [
        "BPU63",
        "BPU104",
    ]


def test_kwitansi_list_filters_by_thp(spj_client):
    from models import Kwitansi

    async def add_stage_two_draft():
        async with spj_client.test_session_maker() as session:
            session.add_all([
                Kwitansi(
                    nomor_kwitansi="002/KW/SPJ/XI/2026",
                    no_bukti="BKT-002",
                    kode_kegiatan="K-01",
                    nama_kegiatan="Belanja ATK",
                    tanggal="2026-11-06",
                    thp="THP II",
                    tahun="2026",
                    jumlah=250000,
                    foto_bukti="[]",
                ),
                Kwitansi(
                    nomor_kwitansi="003/KW/SPJ/X/2026",
                    no_bukti="BKT-003",
                    kode_kegiatan="K-01",
                    nama_kegiatan="Belanja ATK",
                    tanggal="15-10-2026",
                    thp="THP I",
                    tahun="2026",
                    jumlah=175000,
                    foto_bukti="[]",
                ),
            ])
            await session.commit()

    asyncio.run(add_stage_two_draft())

    stage_one = spj_client.get("/api/kwitansi?thp=1")
    stage_two = spj_client.get("/api/kwitansi?thp=2")
    october = spj_client.get("/api/kwitansi?month=10")
    october_stage_one = spj_client.get("/api/kwitansi?month=10&thp=1")

    assert stage_one.status_code == 200
    assert {item["thp"] for item in stage_one.json()["data"]} == {
        "THP I",
        "Tahap I",
    }
    assert stage_two.status_code == 200
    assert [item["thp"] for item in stage_two.json()["data"]] == ["THP II"]
    assert october.status_code == 200
    assert [item["no_bukti"] for item in october.json()["data"]] == ["BKT-003"]
    assert october_stage_one.status_code == 200
    assert [
        item["no_bukti"] for item in october_stage_one.json()["data"]
    ] == ["BKT-003"]


def test_kwitansi_excel_exports_filtered_draft_details_in_kwitansi_order(spj_client):
    from io import BytesIO

    import openpyxl
    from models import Kwitansi, Transaksi

    async def add_export_rows():
        async with spj_client.test_session_maker() as session:
            later_number = Kwitansi(
                nomor_kwitansi="BPU104/01/THP II/2026",
                no_bukti="BPU104",
                kode_kegiatan="K-02",
                nama_kegiatan="Kegiatan nomor 104",
                tanggal="2026-09-10",
                tanggal_nota="2026-09-09",
                thp="THP II",
                tahun="2026",
                fiscal_year=2026,
                jumlah=350,
                nama_toko="Toko 104",
                foto_bukti="[]",
            )
            earlier_number = Kwitansi(
                nomor_kwitansi="BPU63/01/THP II/2026",
                no_bukti="BPU63",
                kode_kegiatan="K-01",
                nama_kegiatan="Kegiatan nomor 63",
                tanggal="2026-09-12",
                tanggal_nota="2026-09-11",
                thp="THP II",
                tahun="2026",
                fiscal_year=2026,
                jumlah=200,
                nama_toko="Toko 63",
                foto_bukti="[]",
            )
            session.add_all([
                later_number,
                earlier_number,
                Transaksi(
                    tanggal="2026-09-10",
                    tanggal_nota="2026-09-09",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BPU104",
                    fiscal_year=2026,
                    uraian="Barang BPU104",
                    volume=3,
                    satuan="buah",
                    harga_satuan=100,
                    pengeluaran=300,
                ),
                Transaksi(
                    tanggal="2026-09-10",
                    tanggal_nota="2026-09-09",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BPU104",
                    fiscal_year=2026,
                    uraian="Barang tambahan BPU104",
                    volume=1,
                    satuan="pak",
                    harga_satuan=50,
                    pengeluaran=50,
                ),
                Transaksi(
                    tanggal="2026-09-12",
                    tanggal_nota="2026-09-11",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BPU63",
                    fiscal_year=2026,
                    uraian="Barang BPU63",
                    volume=2,
                    satuan="rim",
                    harga_satuan=100,
                    pengeluaran=200,
                ),
            ])
            await session.commit()

    asyncio.run(add_export_rows())
    response = spj_client.get(
        "/api/kwitansi/export-excel?fiscal_year=2026&thp=2&month=9"
    )

    assert response.status_code == 200, response.text
    workbook = openpyxl.load_workbook(BytesIO(response.content), data_only=True)
    sheet = workbook["Daftar Draft SPJ"]
    assert [sheet.cell(1, column).value for column in range(1, 12)] == [
        "Tanggal Nota",
        "Tanggal Kwitansi",
        "No Kwitansi",
        "Kegiatan",
        "Toko/Penerima",
        "Uraian",
        "Volume",
        "Satuan",
        "Harga Satuan (Rp)",
        "Jumlah Harga (Rp)",
        "Jumlah Kwitansi (Rp)",
    ]
    assert sheet["C2"].value == "BPU63/01/THP II/2026"
    assert sheet["A2"].value == "11-09-2026"
    assert sheet["B2"].value == "12-09-2026"
    assert sheet["D2"].value == "Kegiatan nomor 63"
    assert sheet["E2"].value == "Toko 63"
    assert sheet["F2"].value == "Barang BPU63"
    assert sheet["G2"].value == 2
    assert sheet["H2"].value == "rim"
    assert sheet["I2"].value == 100
    assert sheet["J2"].value == 200
    assert sheet["K2"].value == 200
    assert sheet["C3"].value == "BPU104/01/THP II/2026"
    assert sheet["A3"].value == "09-09-2026"
    assert sheet["B3"].value == "10-09-2026"
    assert sheet["D3"].value == "Kegiatan nomor 104"
    assert sheet["E3"].value == "Toko 104"
    assert sheet["H3"].value == "buah"
    assert sheet["K3"].value == 350
    assert sheet["A4"].value is None
    assert sheet["B4"].value is None
    assert sheet["C4"].value is None
    assert sheet["D4"].value is None
    assert sheet["E4"].value is None
    assert sheet["F4"].value == "Barang tambahan BPU104"
    assert sheet["H4"].value == "pak"
    assert sheet["K4"].value is None
    assert sheet.freeze_panes == "A2"


def test_kwitansi_excel_uses_activity_name_updated_from_complete_button(spj_client):
    from io import BytesIO

    import openpyxl

    update_response = spj_client.post(
        "/api/kwitansi/1/update-detail",
        json={
            "nama_kegiatan": "Nama kegiatan hasil tombol Lengkapi",
            "tanggal_nota": "2026-11-05",
            "nama_toko": "Penyedia terbaru",
            "jenis_belanja": "umum",
            "data_lampiran": {},
            "uraian": [{
                "nama_barang": "Barang",
                "volume": 1,
                "satuan": "buah",
                "harga_satuan": 150000,
            }],
        },
    )
    assert update_response.status_code == 200, update_response.text

    export_response = spj_client.get("/api/kwitansi/export-excel")
    assert export_response.status_code == 200, export_response.text
    sheet = openpyxl.load_workbook(
        BytesIO(export_response.content), data_only=True
    )["Daftar Draft SPJ"]
    assert sheet["D2"].value == "Nama kegiatan hasil tombol Lengkapi"


def test_arkas_activity_sync_rejects_empty_data(spj_client):
    response = spj_client.post(
        "/api/master-kegiatan/sync-arkas",
        json={"data": []},
    )
    assert response.status_code == 400
    assert "Tidak ada referensi kegiatan ARKAS" in response.json()["detail"]


def test_arkas_import_keeps_existing_receipts_and_vendor_identity(spj_client):
    payload = {
        "mode": "keep",
        "transaksi": [
            {
                "tanggal": "05-11-2026",
                "kode_kegiatan": "02.03.01",
                "kode_rekening": "5.1.02.01",
                "no_bukti": "BPU-001",
                "uraian": "Belanja ATK",
                "volume": 5,
                "satuan": "paket",
                "harga_satuan": 25000,
                "pengeluaran": 125000,
                "nama_toko": "Toko Contoh",
                "alamat_toko": "Jl. Contoh",
                "no_telp_toko": "08123456789",
                "npwp_toko": "01.234.567.8-901.000",
                "no_nota": "NOTA-001",
                "tanggal_nota": "04-11-2026",
            }
        ]
    }

    first = spj_client.post("/api/transaksi/import-arkas", json=payload)
    second = spj_client.post("/api/transaksi/import-arkas", json=payload)

    assert first.status_code == 200
    assert first.json()["saved_count"] == 1
    assert second.status_code == 200
    assert second.json()["saved_count"] == 0
    assert second.json()["skipped_count"] == 1

    async def read_transactions():
        from sqlalchemy import select
        from models import Transaksi

        async with spj_client.test_session_maker() as session:
            result = await session.execute(select(Transaksi))
            return result.scalars().all()

    transactions = asyncio.run(read_transactions())
    assert len(transactions) == 2
    assert {item.no_bukti for item in transactions} == {"BKT-001", "BPU-001"}
    imported = next(item for item in transactions if item.no_bukti == "BPU-001")
    assert imported.kode_kegiatan == "02.03.01"
    assert imported.volume == 5
    assert imported.nama_toko == "Toko Contoh"
    assert imported.alamat_toko == "Jl. Contoh"
    assert imported.no_telp_toko == "08123456789"
    assert imported.npwp_toko == "01.234.567.8-901.000"
    assert imported.no_nota == "NOTA-001"
    response_rows = spj_client.get("/api/transaksi").json()["data"]
    imported_response = next(
        item for item in response_rows if item["no_bukti"] == "BPU-001"
    )
    assert imported_response["nama_toko"] == "Toko Contoh"
    assert imported_response["alamat_toko"] == "Jl. Contoh"


def test_arkas_bnu_receipt_is_visible_and_generates_spj(spj_client):
    scope = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-bnu",
    }
    imported = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "keep",
            "transaksi": [
                {
                    **scope,
                    "tanggal": "05-11-2026",
                    "no_bukti": "BNU01",
                    "kode_kegiatan": "02.03.01",
                    "kode_rekening": "5.1.02.01",
                    "uraian": "Belanja non tunai",
                    "volume": 1,
                    "satuan": "paket",
                    "harga_satuan": 505064,
                    "pengeluaran": 505064,
                }
            ],
        },
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["saved_count"] == 1

    transactions = spj_client.get("/api/transaksi").json()["data"]
    assert [item["no_bukti"] for item in transactions] == ["BNU01"]

    generated = spj_client.post(
        "/api/kwitansi/generate",
        params=scope,
    )
    assert generated.status_code == 200, generated.text
    assert generated.json()["generated"] == 1
    kwitansi = spj_client.get("/api/kwitansi", params=scope)
    assert kwitansi.status_code == 200, kwitansi.text
    assert [item["no_bukti"] for item in kwitansi.json()["data"]] == ["BNU01"]


def test_arkas_import_syncs_spj_vendor_and_preserves_manual_fields(spj_client):
    async def add_existing_spj():
        from models import Kwitansi, Transaksi

        async with spj_client.test_session_maker() as session:
            session.add(
                Transaksi(
                    tanggal="01-11-2026",
                    no_bukti="BPU-EXIST",
                    uraian="Data BKU yang dipertahankan",
                )
            )
            session.add(
                Kwitansi(
                    nomor_kwitansi="BPU-EXIST/02.03.01/THP II/2026",
                    no_bukti="BPU-EXIST",
                    kode_kegiatan="02.03.01",
                    nama_kegiatan="Nama lama",
                    tanggal="01-11-2026",
                    no_bast="BAST-MANUAL",
                    nama_toko="Nama lama",
                    foto_bukti='[{"path":"uploads/keep.png","jenis":"barang"}]',
                    data_lampiran='{"catatan":"tetap"}',
                )
            )
            await session.commit()

    asyncio.run(add_existing_spj())
    response = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "keep",
            "transaksi": [
                {
                    "tanggal": "05-11-2026",
                    "kode_kegiatan": "02.03.01",
                    "nama_kegiatan": "Kegiatan ARKAS",
                    "no_bukti": "BPU-EXIST",
                    "uraian": "Belanja ARKAS",
                    "pengeluaran": 125000,
                    "nama_toko": "Toko ARKAS",
                    "alamat_toko": "Jl. ARKAS",
                    "no_telp_toko": "08123456789",
                    "npwp_toko": "01.234.567.8-901.000",
                    "no_nota": "NOTA-ARKAS",
                    "tanggal_nota": "04-11-2026",
                },
                {
                    "tanggal": "06-11-2026",
                    "kode_kegiatan": "02.03.02",
                    "no_bukti": "BPU-NEW",
                    "uraian": "Rincian lain untuk bukti yang sama",
                    "pengeluaran": 50000,
                },
                {
                    "tanggal": "06-11-2026",
                    "kode_kegiatan": "02.03.03",
                    "nama_kegiatan": "Kegiatan Baru",
                    "no_bukti": "BPU-NEW",
                    "uraian": "Rincian tambahan",
                    "pengeluaran": 25000,
                    "nama_toko": "Toko Baru",
                    "alamat_toko": "Jl. Toko Baru",
                    "no_telp_toko": "08123456789",
                    "npwp_toko": "02.345.678.9-012.000",
                    "no_nota": "NOTA-BARU",
                    "tanggal_nota": "05-11-2026",
                },
            ],
        },
    )

    assert response.status_code == 200
    assert response.json()["skipped_count"] == 1
    assert response.json()["synced_kwitansi_count"] == 0
    assert response.json()["created_kwitansi_count"] == 1

    async def read_spj():
        from sqlalchemy import select
        from models import Kwitansi

        async with spj_client.test_session_maker() as session:
            result = await session.execute(select(Kwitansi))
            return result.scalars().all()

    kwitansi = asyncio.run(read_spj())
    existing = next(row for row in kwitansi if row.no_bukti == "BPU-EXIST")
    created = next(row for row in kwitansi if row.no_bukti == "BPU-NEW")
    assert sum(row.no_bukti == "BPU-NEW" for row in kwitansi) == 1
    assert existing.nama_toko == "Nama lama"
    assert existing.alamat_toko == ""
    assert existing.no_telp_toko == ""
    assert existing.npwp_toko == ""
    assert existing.no_nota == ""
    assert existing.tanggal_nota == ""
    assert existing.no_bast == "BAST-MANUAL"
    assert existing.foto_bukti == '[{"path":"uploads/keep.png","jenis":"barang"}]'
    assert existing.data_lampiran == '{"catatan":"tetap"}'
    assert created.nama_toko == "Toko Baru"
    assert created.kode_kegiatan == "02.03.02"
    assert created.alamat_toko == "Jl. Toko Baru"
    assert created.no_telp_toko == "08123456789"
    assert created.npwp_toko == "02.345.678.9-012.000"
    assert created.no_nota == "NOTA-BARU"
    assert created.jumlah == 75000

    spj_rows = spj_client.get("/api/kwitansi").json()["data"]
    preserved_row = next(row for row in spj_rows if row["no_bukti"] == "BPU-EXIST")
    assert preserved_row["no_telp_toko"] == ""
    assert preserved_row["no_nota"] == ""
    detail = spj_client.get(f"/api/kwitansi/{created.id}").json()["data"]
    assert detail["nama_toko"] == "Toko Baru"
    assert detail["no_telp_toko"] == "08123456789"
    assert detail["no_nota"] == "NOTA-BARU"


def test_generate_spj_groups_same_receipt_and_copies_arkas_vendor(spj_client):
    async def add_transactions():
        from models import Transaksi

        async with spj_client.test_session_maker() as session:
            session.add_all(
                [
                    Transaksi(
                        tanggal="05-11-2026",
                        kode_kegiatan="02.03.01",
                        no_bukti="BPU-GROUP",
                        uraian="Barang pertama",
                        pengeluaran=100000,
                        nama_toko="Toko Sama",
                        alamat_toko="Jl. Sama",
                        no_telp_toko="08123456789",
                        npwp_toko="01.234.567.8-901.000",
                        no_nota="NOTA-GROUP",
                        tanggal_nota="04-11-2026",
                    ),
                    Transaksi(
                        tanggal="05-11-2026",
                        kode_kegiatan="02.03.02",
                        no_bukti="BPU-GROUP",
                        uraian="Barang kedua",
                        pengeluaran=50000,
                        nama_toko="Toko Sama",
                        alamat_toko="Jl. Sama",
                        no_telp_toko="08123456789",
                        npwp_toko="01.234.567.8-901.000",
                        no_nota="NOTA-GROUP",
                        tanggal_nota="04-11-2026",
                    ),
                ]
            )
            await session.commit()

    asyncio.run(add_transactions())
    response = spj_client.post("/api/kwitansi/generate")

    assert response.status_code == 200
    rows = spj_client.get("/api/kwitansi").json()["data"]
    grouped_rows = [row for row in rows if row["no_bukti"] == "BPU-GROUP"]
    assert len(grouped_rows) == 1
    assert grouped_rows[0]["jumlah"] == 150000
    assert grouped_rows[0]["nama_toko"] == "Toko Sama"
    assert grouped_rows[0]["alamat_toko"] == "Jl. Sama"
    assert grouped_rows[0]["no_telp_toko"] == "08123456789"
    assert grouped_rows[0]["npwp_toko"] == "01.234.567.8-901.000"
    assert grouped_rows[0]["no_nota"] == "NOTA-GROUP"


def test_arkas_import_update_only_changes_items_with_newer_source_timestamp(spj_client):
    async def add_existing_rows():
        from models import RekapPajak, Transaksi

        async with spj_client.test_session_maker() as session:
            session.add_all(
                [
                    Transaksi(
                        tanggal="01-11-2026",
                        kode_kegiatan="02.01",
                        kode_rekening="5.1.1",
                        no_bukti="BPU-UPDATE",
                        uraian="Barang pertama",
                        arkas_item_id="rapbs-1",
                        arkas_updated_at="2026-03-10 10:00:00",
                        fiscal_year=2026,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                    Transaksi(
                        tanggal="01-11-2026",
                        kode_kegiatan="02.02",
                        kode_rekening="5.1.2",
                        no_bukti="BPU-UPDATE",
                        uraian="Barang kedua",
                        arkas_item_id="rapbs-2",
                        arkas_updated_at="2026-03-10 12:00:00",
                        fiscal_year=2026,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                    RekapPajak(
                        arkas_id="tax-1",
                        tanggal="01-11-2026",
                        no_bukti="BPU-KEEP",
                        uraian="Pajak lama",
                        jenis_pajak="PPh 21",
                        nominal_pajak=100,
                        arkas_updated_at="2026-03-10 10:00:00",
                        fiscal_year=2026,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                    RekapPajak(
                        arkas_id="tax-2",
                        tanggal="01-11-2026",
                        no_bukti="BPU-KEEP",
                        uraian="Pajak lebih baru",
                        jenis_pajak="PPh 22",
                        nominal_pajak=200,
                        arkas_updated_at="2026-03-10 12:00:00",
                        fiscal_year=2026,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                ]
            )
            await session.commit()

    asyncio.run(add_existing_rows())
    response = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "update",
            "transaksi": [
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-UPDATE",
                    "kode_kegiatan": "02.01",
                    "kode_rekening": "5.1.1",
                    "uraian": "Barang pertama diperbarui",
                    "volume": 1,
                    "pengeluaran": 100,
                    "arkas_item_id": "rapbs-1",
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-UPDATE",
                    "kode_kegiatan": "02.02",
                    "kode_rekening": "5.1.2",
                    "uraian": "Barang kedua dari sumber lama",
                    "volume": 2,
                    "pengeluaran": 200,
                    "arkas_item_id": "rapbs-2",
                    "source_updated_at": "2026-03-10 11:30:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-UPDATE",
                    "kode_kegiatan": "02.03",
                    "kode_rekening": "5.1.3",
                    "uraian": "Barang baru",
                    "pengeluaran": 300,
                    "arkas_item_id": "rapbs-3",
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
            ],
            "pajak": [
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-KEEP",
                    "uraian": "Pajak pertama",
                    "jenis_pajak": "PPh 21",
                    "nominal_pajak": 150,
                    "arkas_id": "tax-1",
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-KEEP",
                    "uraian": "Pajak kedua dari sumber lama",
                    "jenis_pajak": "PPh 22",
                    "nominal_pajak": 250,
                    "arkas_id": "tax-2",
                    "source_updated_at": "2026-03-10 11:30:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-KEEP",
                    "uraian": "Pajak baru",
                    "jenis_pajak": "PPh 23",
                    "nominal_pajak": 300,
                    "arkas_id": "tax-3",
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
            ],
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert result["deleted_count"] == 0
    assert result["saved_count"] == 1
    assert result["updated_count"] == 1
    assert result["saved_tax_count"] == 1
    assert result["updated_tax_count"] == 1
    assert result["skipped_count"] == 2

    async def read_rows():
        from sqlalchemy import select
        from models import RekapPajak, Transaksi

        async with spj_client.test_session_maker() as session:
            transactions = (
                await session.execute(
                    select(Transaksi).where(
                        Transaksi.no_bukti == "BPU-UPDATE"
                    )
                )
            ).scalars().all()
            taxes = (
                await session.execute(
                    select(RekapPajak).where(
                        RekapPajak.no_bukti == "BPU-KEEP"
                    )
                )
            ).scalars().all()
            return transactions, taxes

    rows, taxes = asyncio.run(read_rows())
    assert {
        (row.arkas_item_id, row.uraian, row.pengeluaran, row.arkas_updated_at)
        for row in rows
    } == {
        ("rapbs-1", "Barang pertama diperbarui", 100, "2026-03-10 11:00:00"),
        ("rapbs-2", "Barang kedua", 0, "2026-03-10 12:00:00"),
        ("rapbs-3", "Barang baru", 300, "2026-03-10 11:00:00"),
    }
    assert {
        (row.jenis_pajak, row.uraian, row.nominal_pajak, row.arkas_updated_at)
        for row in taxes
    } == {
        ("PPh 21", "Pajak pertama", 150, "2026-03-10 11:00:00"),
        ("PPh 22", "Pajak lebih baru", 200, "2026-03-10 12:00:00"),
        ("PPh 23", "Pajak baru", 300, "2026-03-10 11:00:00"),
    }


def test_arkas_import_keep_only_adds_new_items(spj_client):
    async def add_existing_rows():
        from models import Kwitansi, RekapPajak, Transaksi

        async with spj_client.test_session_maker() as session:
            session.add_all(
                [
                    Transaksi(
                        tanggal="01-11-2026",
                        kode_kegiatan="02.01",
                        kode_rekening="5.1.1",
                        no_bukti="BPU-WHITE",
                        uraian="Deskripsi lama",
                        pengeluaran=100,
                        nama_toko="Toko lama",
                        fiscal_year=2026,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                    RekapPajak(
                        arkas_id="tax-existing",
                        tanggal="01-11-2026",
                        no_bukti="BPU-WHITE",
                        uraian="Pajak lama",
                        jenis_pajak="PPh 21",
                        nominal_pajak=50,
                        fiscal_year=2026,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                    Kwitansi(
                        nomor_kwitansi="BPU-WHITE/EXISTING",
                        no_bukti="BPU-WHITE",
                        tanggal="01-11-2026",
                        nama_toko="Toko lama",
                        fiscal_year=2026,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                ]
            )
            await session.commit()

    asyncio.run(add_existing_rows())
    response = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "keep",
            "transaksi": [
                {
                    "tanggal": "05-11-2026",
                    "kode_kegiatan": "02.01",
                    "kode_rekening": "5.1.1",
                    "no_bukti": "BPU-WHITE",
                    "uraian": "Deskripsi baru dari ARKAS",
                    "pengeluaran": 250,
                    "arkas_item_id": "rapbs-old",
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
                {
                    "tanggal": "05-11-2026",
                    "kode_kegiatan": "02.02",
                    "kode_rekening": "5.1.2",
                    "no_bukti": "BPU-WHITE",
                    "uraian": "Item baru",
                    "pengeluaran": 200,
                    "arkas_item_id": "rapbs-new",
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
            ],
            "pajak": [
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-WHITE",
                    "uraian": "Pajak lama diperbarui",
                    "jenis_pajak": "PPh 21",
                    "nominal_pajak": 75,
                    "arkas_id": "tax-existing",
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-WHITE",
                    "uraian": "Pajak baru",
                    "jenis_pajak": "PPh 23",
                    "nominal_pajak": 25,
                    "source_updated_at": "2026-03-10 11:00:00",
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "budget_id": "101",
                },
            ],
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert result["saved_count"] == 1
    assert result["updated_count"] == 0
    assert result["saved_tax_count"] == 1
    assert result["updated_tax_count"] == 0
    assert result["skipped_count"] == 2

    async def read_existing_rows():
        from sqlalchemy import select
        from models import Kwitansi, RekapPajak, Transaksi

        async with spj_client.test_session_maker() as session:
            transaction = (
                await session.execute(
                    select(Transaksi).where(
                        Transaksi.no_bukti == "BPU-WHITE",
                        Transaksi.kode_kegiatan == "02.01",
                    )
                )
            ).scalars().one()
            tax = (
                await session.execute(
                    select(RekapPajak).where(
                        RekapPajak.no_bukti == "BPU-WHITE",
                        RekapPajak.jenis_pajak == "PPh 21",
                    )
                )
            ).scalars().one()
            kwitansi = (
                await session.execute(
                    select(Kwitansi).where(
                        Kwitansi.nomor_kwitansi == "BPU-WHITE/EXISTING"
                    )
                )
            ).scalars().one()
            return transaction, tax, kwitansi

    transaction, tax, kwitansi = asyncio.run(read_existing_rows())
    assert (transaction.uraian, transaction.pengeluaran, transaction.nama_toko) == (
        "Deskripsi lama",
        100,
        "Toko lama",
    )
    assert (tax.uraian, tax.nominal_pajak) == ("Pajak lama", 50)
    assert kwitansi.nama_toko == "Toko lama"


def test_arkas_import_replace_all_removes_existing_transactions(spj_client):
    response = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "replace_all",
            "transaksi": [
                {
                    "tanggal": "05-11-2026",
                    "no_bukti": "BPU-REPLACE",
                    "uraian": "Data pengganti",
                    "pengeluaran": 500,
                }
            ],
        },
    )
    assert response.status_code == 200
    assert response.json()["deleted_count"] == 1
    assert response.json()["saved_count"] == 1

    async def read_rows():
        from sqlalchemy import select
        from models import Transaksi

        async with spj_client.test_session_maker() as session:
            result = await session.execute(select(Transaksi))
            return result.scalars().all()

    rows = asyncio.run(read_rows())
    assert len(rows) == 1
    assert rows[0].no_bukti == "BPU-REPLACE"


def test_arkas_replace_scope_preserves_same_receipt_in_other_fiscal_context(spj_client):
    async def seed_scoped_rows():
        from models import Kwitansi, Transaksi

        async with spj_client.test_session_maker() as session:
            session.add_all(
                [
                    Transaksi(
                        tanggal="01-11-2025",
                        no_bukti="BPU-DUP",
                        uraian="Target lama",
                        fiscal_year=2025,
                        source_fund_id="1",
                        source_fund_name="BOS",
                        budget_id="101",
                        budget_name="Anggaran 2025 BOS",
                    ),
                    Transaksi(
                        tanggal="01-11-2026",
                        no_bukti="BPU-DUP",
                        uraian="Di luar lingkup",
                        fiscal_year=2026,
                        source_fund_id="2",
                        source_fund_name="DAK",
                        budget_id="202",
                        budget_name="Anggaran 2026 DAK",
                    ),
                ]
            )
            session.add(
                Kwitansi(
                    nomor_kwitansi="BPU-DUP-OUTSIDE",
                    no_bukti="BPU-DUP",
                    tanggal="01-11-2026",
                    fiscal_year=2026,
                    source_fund_id="2",
                    source_fund_name="DAK",
                    budget_id="202",
                    budget_name="Anggaran 2026 DAK",
                )
            )
            await session.commit()

    asyncio.run(seed_scoped_rows())
    response = spj_client.post(
        "/api/transaksi/import-arkas",
        json={
            "mode": "replace_all",
            "transaksi": [
                {
                    "tanggal": "05-11-2025",
                    "no_bukti": "BPU-DUP",
                    "uraian": "Target baru",
                    "pengeluaran": 500,
                    "fiscal_year": 2025,
                    "source_fund_id": "1",
                    "source_fund_name": "BOS",
                    "budget_id": "101",
                    "budget_name": "Anggaran 2025 BOS",
                }
            ],
        },
    )
    assert response.status_code == 200
    assert response.json()["deleted_count"] == 1

    async def read_scope_rows():
        from sqlalchemy import select
        from models import Kwitansi, Transaksi

        async with spj_client.test_session_maker() as session:
            transactions = (await session.execute(select(Transaksi))).scalars().all()
            kwitansi = (await session.execute(select(Kwitansi))).scalars().all()
            return transactions, kwitansi

    transactions, kwitansi = asyncio.run(read_scope_rows())
    assert {(item.fiscal_year, item.uraian) for item in transactions if item.no_bukti == "BPU-DUP"} == {
        (2025, "Target baru"),
        (2026, "Di luar lingkup"),
    }
    assert any(item.nomor_kwitansi == "BPU-DUP-OUTSIDE" for item in kwitansi)


def test_arkas_import_update_key_includes_fiscal_context(spj_client):
    payload = {
        "mode": "update",
        "transaksi": [
            {
                "tanggal": "05-11-2025",
                "no_bukti": "BPU-COLLIDE",
                "uraian": "BOS",
                "pengeluaran": 100,
                "fiscal_year": 2025,
                "source_fund_id": "1",
                "budget_id": "101",
            },
            {
                "tanggal": "05-11-2026",
                "no_bukti": "BPU-COLLIDE",
                "uraian": "DAK",
                "pengeluaran": 200,
                "fiscal_year": 2026,
                "source_fund_id": "2",
                "budget_id": "202",
            },
        ],
    }
    response = spj_client.post("/api/transaksi/import-arkas", json=payload)
    assert response.status_code == 400
    assert "satu tahun" in response.json()["detail"]


def test_arkas_activity_references_are_scoped_by_year_and_source(spj_client):
    for year, source_id, name in (
        (2025, "1", "Kegiatan BOS 2025"),
        (2026, "2", "Kegiatan DAK 2026"),
    ):
        response = spj_client.post(
            "/api/master-kegiatan/sync-arkas",
            json={
                "data": [
                    {
                        "kode_kegiatan": "02.03.01",
                        "nama_kegiatan": name,
                        "fiscal_year": year,
                        "source_fund_id": source_id,
                        "source_fund_name": f"Sumber {source_id}",
                    }
                ]
            },
        )
        assert response.status_code == 200
        assert response.json()["created_count"] == 1

    first = spj_client.get(
        "/api/master-kegiatan?fiscal_year=2025&source_fund_id=1"
    )
    second = spj_client.get(
        "/api/master-kegiatan?fiscal_year=2026&source_fund_id=2"
    )
    assert first.status_code == second.status_code == 200
    assert {
        item["nama_kegiatan"]
        for item in first.json()["data"]
        if item["kode_kegiatan"] == "02.03.01"
    } == {"Kegiatan BOS 2025"}
    assert {
        item["nama_kegiatan"]
        for item in second.json()["data"]
        if item["kode_kegiatan"] == "02.03.01"
    } == {"Kegiatan DAK 2026"}


def test_fiscal_filters_keep_legacy_rows_separate(spj_client):
    async def add_other_scope():
        from models import Transaksi

        async with spj_client.test_session_maker() as session:
            session.add(
                Transaksi(
                    tanggal="05-11-2026",
                    no_bukti="BPU-FILTER",
                    uraian="Scoped row",
                    fiscal_year=2026,
                    source_fund_id="BOS",
                    budget_id="budget-2026",
                )
            )
            session.add(
                Transaksi(
                    tanggal="05-11-2026",
                    no_bukti="BPU-LEGACY",
                    uraian="Legacy row",
                )
            )
            await session.commit()

    asyncio.run(add_other_scope())
    scoped = spj_client.get(
        "/api/transaksi?fiscal_year=2026&source_fund_id=BOS&budget_id=budget-2026"
    )
    unspecified = spj_client.get(
        "/api/transaksi?fiscal_year=unspecified&source_fund_id=unspecified&budget_id=unspecified"
    )
    assert scoped.status_code == unspecified.status_code == 200
    assert [row["no_bukti"] for row in scoped.json()["data"]] == ["BPU-FILTER"]
    assert "BPU-LEGACY" in {
        row["no_bukti"] for row in unspecified.json()["data"]
    }


def test_spj_generation_groups_receipts_per_fiscal_context(spj_client):
    async def add_receipt_collisions():
        from models import Transaksi

        async with spj_client.test_session_maker() as session:
            session.add_all(
                [
                    Transaksi(
                        tanggal="05-11-2025",
                        no_bukti="BPU-CROSS-CONTEXT",
                        kode_kegiatan="K-01",
                        uraian="BOS detail",
                        pengeluaran=100,
                        fiscal_year=2025,
                        source_fund_id="1",
                        budget_id="101",
                    ),
                    Transaksi(
                        tanggal="05-11-2026",
                        no_bukti="BPU-CROSS-CONTEXT",
                        kode_kegiatan="K-01",
                        uraian="DAK detail",
                        pengeluaran=200,
                        fiscal_year=2026,
                        source_fund_id="2",
                        budget_id="202",
                    ),
                ]
            )
            await session.commit()

    asyncio.run(add_receipt_collisions())
    response = spj_client.post("/api/kwitansi/generate")
    assert response.status_code == 200
    rows = spj_client.get("/api/kwitansi").json()["data"]
    grouped = [
        item for item in rows if item["no_bukti"] == "BPU-CROSS-CONTEXT"
    ]
    assert len(grouped) == 2
    assert {
        (item["fiscal_year"], item["source_fund_id"], item["budget_id"])
        for item in grouped
    } == {(2025, "1", "101"), (2026, "2", "202")}
    assert all(
        "/1-101" not in item["nomor_kwitansi"]
        and "/2-202" not in item["nomor_kwitansi"]
        for item in grouped
    )


def test_rkas_sync_persists_context_and_monthly_items(spj_client):
    payload = {
        "data": [
            {
                "fiscal_year": 2026,
                "source_fund_id": "1",
                "source_fund_name": "BOSP Reguler",
                "budget_id": "budget-2026-1",
                "revision": 200,
                "pagu": 1200000,
                "items": [
                    {
                        "item_id": "rapbs-1",
                        "id_barang": "barang-1",
                        "annual_volume": 3,
                        "annual_amount": 250000,
                        "activity_code": "02.01",
                        "activity_name": "Kegiatan",
                        "account_code": "5.1.02",
                        "account_name": "Belanja Barang",
                        "description": "Alat tulis",
                        "month": 1,
                        "volume": 2,
                        "unit": "paket",
                        "unit_price": 100000,
                        "amount": 200000,
                    },
                    {
                        "item_id": "rapbs-1",
                        "id_barang": "barang-1",
                        "annual_volume": 3,
                        "annual_amount": 250000,
                        "activity_code": "02.01",
                        "activity_name": "Kegiatan",
                        "account_code": "5.1.02",
                        "account_name": "Belanja Barang",
                        "description": "Alat tulis",
                        "month": 2,
                        "volume": 1,
                        "unit": "paket",
                        "unit_price": 50000,
                        "amount": 50000,
                    },
                    {
                        "item_id": "rapbs-1",
                        "id_barang": "barang-1",
                        "annual_volume": 3,
                        "annual_amount": 250000,
                        "activity_code": "02.01",
                        "activity_name": "Kegiatan",
                        "account_code": "5.1.02",
                        "account_name": "Belanja Barang",
                        "description": "Alat tulis tambahan",
                        "month": 1,
                        "volume": 1,
                        "unit": "paket",
                        "unit_price": 30000,
                        "amount": 30000,
                    },
                ],
            }
        ]
    }

    synced = spj_client.post("/api/rkas/sync", json=payload)
    assert synced.status_code == 200
    assert synced.json()["item_count"] == 2
    assert synced.json()["restart_required"] is False
    contexts = spj_client.get("/api/rkas")
    assert contexts.status_code == 200
    assert contexts.json()["data"] == [
        {
            "fiscal_year": 2026,
            "source_fund_id": "1",
            "source_fund_name": "BOSP Reguler",
            "budget_id": "budget-2026-1",
            "revision": 200,
            "pagu": 1200000,
            "is_active": None,
            "revision_label": "Perubahan ke-2",
        }
    ]

    params = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-2026-1",
    }
    details = spj_client.get("/api/rkas/items", params=params)
    assert details.status_code == 200
    assert [item["month"] for item in details.json()["data"]] == [1, 2]
    assert [item["amount"] for item in details.json()["data"]] == [30000, 50000]
    assert all(item["id_barang"] == "barang-1" for item in details.json()["data"])
    assert all(item["annual_volume"] == 3 for item in details.json()["data"])
    assert all(item["annual_amount"] == 250000 for item in details.json()["data"])
    assert details.json()["context"]["revision_label"] == "Perubahan ke-2"
    assert details.json()["context"]["pagu"] == 1200000

    payload["data"][0]["items"] = [payload["data"][0]["items"][1]]
    replaced = spj_client.post("/api/rkas/sync", json=payload)
    assert replaced.status_code == 200
    assert replaced.json()["updated_count"] == 1
    updated_details = spj_client.get("/api/rkas/items", params=params)
    assert len(updated_details.json()["data"]) == 1
    assert updated_details.json()["data"][0]["month"] == 2


def test_rkas_sync_notifies_when_duplicate_budget_ids_can_be_migrated(spj_client):
    response = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOS Reguler",
                    "budget_id": "budget-old",
                    "revision": 102,
                    "pagu": 164160000,
                    "items": [],
                },
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOS Reguler",
                    "budget_id": "budget-new",
                    "revision": 103,
                    "pagu": 164160000,
                    "items": [],
                },
            ]
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["restart_required"] is True
    assert response.json()["restart_scopes"] == [
        {"fiscal_year": 2026, "source_fund_name": "BOS Reguler"}
    ]


def test_rkas_sync_preserves_arkas_active_revision_state(spj_client):
    response = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOS Reguler",
                    "budget_id": "budget-initial",
                    "revision": 0,
                    "pagu": 100,
                    "is_active": False,
                    "items": [],
                },
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOS Reguler",
                    "budget_id": "budget-revision",
                    "revision": 101,
                    "pagu": 110,
                    "is_active": True,
                    "items": [],
                },
            ]
        },
    )

    assert response.status_code == 200, response.text
    contexts = spj_client.get("/api/rkas").json()["data"]
    assert {
        context["budget_id"]: context["is_active"] for context in contexts
    } == {
        "budget-initial": False,
        "budget-revision": True,
    }


def test_draft_rkas_saves_rows_without_an_item_reference(spj_client):
    synced_rkas = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOSP Reguler",
                    "budget_id": "budget-2026-no-reference",
                    "items": [
                        {
                            "item_id": "rkas-item-no-reference",
                            "id_barang": "",
                            "activity_code": "02.02.01",
                            "activity_name": "Kegiatan tanpa referensi",
                            "account_code": "5.1.02.01",
                            "description": "Nama resmi dari ARKAS",
                            "month": 1,
                            "volume": 2,
                            "unit": "unit",
                            "unit_price": 1000,
                            "amount": 2000,
                        }
                    ],
                }
            ]
        },
    )
    assert synced_rkas.status_code == 200, synced_rkas.text

    scope = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-2026-no-reference",
    }
    saved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **scope,
            "items": [
                {
                    "source_item_id": "rkas-item-no-reference",
                    "source_snapshot": {
                        "activity_name": "Kegiatan tanpa referensi",
                        "account_code": "5.1.02.01",
                        "id_barang": "",
                        "item_name": "Nama resmi dari ARKAS",
                        "display_item_name": "Nama resmi dari ARKAS",
                        "reference_id": None,
                        "unit": "unit",
                        "unit_price": 1000,
                    },
                    "activity_name": "Kegiatan tanpa referensi",
                    "nama_barang_custom": "Nama manual",
                    "explanation": "Penjelasan yang diubah pengguna",
                    "unit": "unit",
                    "monthly_volumes": [2] + [0] * 11,
                    "unit_price": 1000,
                }
            ],
        },
    )
    assert saved.status_code == 200, saved.text

    loaded = spj_client.get("/api/rkas/draft/items", params=scope)
    assert loaded.status_code == 200, loaded.text
    row = loaded.json()["data"][0]
    assert row["master_barang_arkas_id"] is None
    assert row["source_item_id"] == "rkas-item-no-reference"
    assert row["source_snapshot"] == {
        "activity_name": "Kegiatan tanpa referensi",
        "account_code": "5.1.02.01",
        "id_barang": "",
        "item_name": "Nama resmi dari ARKAS",
        "display_item_name": "Nama resmi dari ARKAS",
        "reference_id": None,
        "unit": "unit",
        "unit_price": 1000,
    }
    assert row["nama_barang"] == "Nama resmi dari ARKAS"
    assert row["nama_barang_custom"] == "Nama manual"
    assert row["explanation"] == "Penjelasan yang diubah pengguna"
    assert row["satuan"] == "unit"

    resynced = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOSP Reguler",
                    "budget_id": "budget-2026-no-reference",
                    "items": [
                        {
                            "item_id": "rkas-item-no-reference",
                            "id_barang": "barang-baru",
                            "activity_code": "02.02.01",
                            "activity_name": "Kegiatan tanpa referensi",
                            "account_code": "5.1.02.09",
                            "description": "Nama ARKAS yang baru",
                            "month": 1,
                            "volume": 4,
                            "unit": "paket",
                            "unit_price": 2000,
                            "amount": 8000,
                        }
                    ],
                }
            ]
        },
    )
    assert resynced.status_code == 200, resynced.text

    reloaded = spj_client.get("/api/rkas/draft/items", params=scope)
    assert reloaded.status_code == 200, reloaded.text
    row_after_sync = reloaded.json()["data"][0]
    assert row_after_sync["source_snapshot"] == row["source_snapshot"]
    assert row_after_sync["kode_rekening"] == "5.1.02.01"
    assert row_after_sync["id_barang"] == ""
    assert row_after_sync["nama_barang"] == "Nama resmi dari ARKAS"
    assert row_after_sync["satuan"] == "unit"
    assert row_after_sync["nama_barang_custom"] == "Nama manual"
    assert row_after_sync["explanation"] == "Penjelasan yang diubah pengguna"
    assert row_after_sync["monthly_volumes"] == [2] + [0] * 11
    assert row_after_sync["unit_price"] == 1000


def test_rkas_reference_snapshot_removes_stale_items_and_detaches_drafts(
    spj_client,
):
    synced_rkas = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOSP Reguler",
                    "budget_id": "budget-2026-stale-reference",
                    "items": [
                        {
                            "item_id": "rkas-item-stale-reference",
                            "id_barang": "old-item",
                            "account_code": "5.1.02.01",
                            "description": "Nama resmi dari ARKAS",
                            "month": 1,
                            "volume": 1,
                            "unit": "unit",
                            "unit_price": 1000,
                            "amount": 1000,
                        }
                    ],
                }
            ]
        },
    )
    assert synced_rkas.status_code == 200, synced_rkas.text
    reference_sync = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "kode_rekening": "5.1.02.01",
                    "id_barang": "old-item",
                    "nama_barang": "Referensi lama",
                    "satuan": "unit",
                }
            ]
        },
    )
    assert reference_sync.status_code == 200, reference_sync.text
    reference_id = spj_client.get(
        "/api/master-barang-arkas",
        params={"fiscal_year": "2026", "source_fund_id": "1"},
    ).json()["data"][0]["id"]

    scope = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-2026-stale-reference",
    }
    saved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **scope,
            "items": [
                {
                    "master_barang_arkas_id": reference_id,
                    "source_item_id": "rkas-item-stale-reference",
                    "activity_name": "Kegiatan dengan referensi usang",
                    "unit": "unit",
                    "monthly_volumes": [1] + [0] * 11,
                    "unit_price": 1000,
                }
            ],
        },
    )
    assert saved.status_code == 200, saved.text

    removed = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "fiscal_year": 2026,
            "source_fund_id": "1",
            "replace_scope": True,
            "data": [],
        },
    )
    assert removed.status_code == 200, removed.text
    assert removed.json()["deleted_count"] == 1

    loaded = spj_client.get("/api/rkas/draft/items", params=scope)
    assert loaded.status_code == 200, loaded.text
    row = loaded.json()["data"][0]
    assert row["master_barang_arkas_id"] is None
    assert row["nama_barang_custom"] == "Referensi lama"
    assert spj_client.get(
        "/api/master-barang-arkas",
        params={"fiscal_year": "2026", "source_fund_id": "1"},
    ).json()["data"] == []


def test_stale_reference_sync_preserves_custom_name_and_source_snapshot(spj_client):
    scope = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-stale-reference",
    }
    synced_rkas = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOSP Reguler",
                    "budget_id": scope["budget_id"],
                    "items": [
                        {
                            "item_id": "rkas-stale-reference",
                            "activity_code": "02.02.01",
                            "activity_name": "Kegiatan",
                            "account_code": "5.1.02.01",
                            "description": "Barang sumber",
                            "month": 1,
                            "volume": 1,
                            "unit": "unit",
                            "unit_price": 100,
                            "amount": 100,
                        }
                    ],
                }
            ]
        },
    )
    assert synced_rkas.status_code == 200, synced_rkas.text

    synced_reference = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "kode_rekening": "5.1.02.01",
                    "id_barang": "item-stale",
                    "nama_barang": "Nama referensi sumber",
                    "satuan": "unit",
                }
            ]
        },
    )
    assert synced_reference.status_code == 200, synced_reference.text
    reference = spj_client.get(
        "/api/master-barang-arkas",
        params={"fiscal_year": 2026, "source_fund_id": "1"},
    ).json()["data"][0]

    saved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **scope,
            "items": [
                {
                    "master_barang_arkas_id": reference["id"],
                    "activity_name": "Kegiatan",
                    "unit": "unit",
                    "monthly_volumes": [1] + [0] * 11,
                    "unit_price": 100,
                },
                {
                    "master_barang_arkas_id": reference["id"],
                    "activity_name": "Kegiatan lain",
                    "nama_barang_custom": "Nama pilihan pengguna",
                    "unit": "unit",
                    "monthly_volumes": [0, 1] + [0] * 10,
                    "unit_price": 100,
                },
            ],
        },
    )
    assert saved.status_code == 200, saved.text

    removed_reference = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "data": [],
            "fiscal_year": 2026,
            "source_fund_id": "1",
            "replace_scope": True,
        },
    )
    assert removed_reference.status_code == 200, removed_reference.text
    loaded = spj_client.get("/api/rkas/draft/items", params=scope)
    assert loaded.status_code == 200, loaded.text
    rows = loaded.json()["data"]
    row_by_activity = {row["activity_name"]: row for row in rows}
    assert row_by_activity["Kegiatan"]["nama_barang_custom"] == ""
    assert (
        row_by_activity["Kegiatan"]["nama_barang"] == "Nama referensi sumber"
    )
    assert (
        row_by_activity["Kegiatan lain"]["nama_barang_custom"]
        == "Nama pilihan pengguna"
    )
    assert (
        row_by_activity["Kegiatan lain"]["nama_barang"]
        == "Nama referensi sumber"
    )
    assert all(row["master_barang_arkas_id"] is None for row in rows)

    resaved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **scope,
            "items": [
                {
                    "source_snapshot": row["source_snapshot"],
                    "activity_name": row["activity_name"],
                    "nama_barang_custom": row["nama_barang_custom"],
                    "unit": row["satuan"],
                    "monthly_volumes": row["monthly_volumes"],
                    "unit_price": row["unit_price"],
                }
                for row in rows
            ],
        },
    )
    assert resaved.status_code == 200, resaved.text


def test_draft_rkas_persists_months_and_validates_reference_price(spj_client):
    synced_rkas = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOSP Reguler",
                    "budget_id": "budget-2026-1",
                    "items": [
                        {
                            "item_id": "rkas-item",
                            "month": 1,
                            "amount": 500000,
                            "unit": "peserta didik",
                        }
                    ],
                }
            ]
        },
    )
    assert synced_rkas.status_code == 200, synced_rkas.text

    synced_references = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "kode_rekening": "5.1.02.01",
                    "id_barang": "item-bounded",
                    "nama_barang": "Barang Berbatas",
                    "satuan": "buah",
                    "harga_terendah": 50,
                    "harga_tertinggi": 100,
                },
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "kode_rekening": "5.1.02.01",
                    "id_barang": "item-unbounded",
                    "nama_barang": "Barang Bebas",
                    "satuan": "paket",
                    "harga_terendah": 0,
                    "harga_tertinggi": 0,
                },
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "kode_rekening": "5.1.02.01",
                    "id_barang": "item-blank-price",
                    "nama_barang": "Harga Belum Diisi",
                    "satuan": "unit",
                    "harga_terendah": 50,
                    "harga_tertinggi": 100,
                },
            ]
        },
    )
    assert synced_references.status_code == 200, synced_references.text
    synced_other_scope_reference = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "data": [
                {
                    "fiscal_year": 2027,
                    "source_fund_id": "2",
                    "kode_rekening": "5.1.02.01",
                    "id_barang": "item-other-scope",
                    "nama_barang": "Barang Beda Konteks",
                    "satuan": "unit",
                    "harga_terendah": 0,
                    "harga_tertinggi": 0,
                }
            ]
        },
    )
    assert synced_other_scope_reference.status_code == 200
    references = spj_client.get(
        "/api/master-barang-arkas",
        params={"fiscal_year": "2026", "source_fund_id": "1"},
    ).json()["data"]
    reference_ids = {item["id_barang"]: item["id"] for item in references}
    other_scope_references = spj_client.get(
        "/api/master-barang-arkas",
        params={"fiscal_year": "2027", "source_fund_id": "2"},
    ).json()["data"]
    reference_ids.update(
        {item["id_barang"]: item["id"] for item in other_scope_references}
    )

    base_payload = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-2026-1",
    }
    out_of_range = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {
                    "master_barang_arkas_id": reference_ids["item-bounded"],
                    "monthly_volumes": [1] + [0] * 11,
                    "unit_price": 101,
                }
            ],
        },
    )
    assert out_of_range.status_code == 400

    below_range = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {
                    "master_barang_arkas_id": reference_ids["item-bounded"],
                    "monthly_volumes": [1] + [0] * 11,
                    "unit_price": 49,
                }
            ],
        },
    )
    assert below_range.status_code == 400

    invalid_unit = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {
                    "master_barang_arkas_id": reference_ids["item-bounded"],
                    "unit": "satuan-tidak-terdaftar",
                    "monthly_volumes": [1] + [0] * 11,
                    "unit_price": 75,
                }
            ],
        },
    )
    assert invalid_unit.status_code == 400

    source_unit = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {
                    "master_barang_arkas_id": reference_ids["item-bounded"],
                    "unit": "peserta didik",
                    "monthly_volumes": [1] + [0] * 11,
                    "unit_price": 75,
                }
            ],
        },
    )
    assert source_unit.status_code == 200, source_unit.text

    saved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {
                    "master_barang_arkas_id": reference_ids["item-bounded"],
                    "source_item_id": "rkas-source-1",
                    "activity_code": "02.02.01.",
                    "activity_name": "Kegiatan Pelatihan",
                    "nama_barang_custom": "Nama Barang Sesuai SIPD",
                    "unit": "paket",
                    "explanation": "Belanja untuk kegiatan pelatihan.",
                    "monthly_volumes": [2] + [0] * 11,
                    "unit_price": 75,
                },
                {
                    "master_barang_arkas_id": reference_ids["item-unbounded"],
                    "monthly_volumes": [0, 3] + [0] * 10,
                    "unit_price": 1000,
                },
                {
                    "master_barang_arkas_id": reference_ids["item-blank-price"],
                    "monthly_volumes": [0] * 12,
                    "unit_price": None,
                },
                {
                    "master_barang_arkas_id": reference_ids["item-other-scope"],
                    "monthly_volumes": [0, 0, 4] + [0] * 9,
                    "unit_price": 2500,
                },
            ],
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["item_count"] == 4

    loaded = spj_client.get(
        "/api/rkas/draft/items",
        params=base_payload,
    )
    assert loaded.status_code == 200, loaded.text
    assert loaded.json()["source_synced_after_draft"] is False
    rows = loaded.json()["data"]
    assert rows[0]["monthly_volumes"] == [2] + [0] * 11
    assert rows[0]["unit_price"] == 75
    assert rows[0]["source_item_id"] == "rkas-source-1"
    assert rows[0]["activity_code"] == "02.02.01."
    assert rows[0]["activity_name"] == "Kegiatan Pelatihan"
    assert rows[0]["nama_barang"] == "Barang Berbatas"
    assert rows[0]["nama_barang_custom"] == "Nama Barang Sesuai SIPD"
    assert rows[0]["kode_rekening"] == "5.1.02.01"
    assert rows[0]["id_barang"] == "item-bounded"
    assert rows[0]["satuan"] == "paket"
    assert rows[0]["explanation"] == "Belanja untuk kegiatan pelatihan."
    assert rows[1]["unit_price"] == 1000
    assert rows[2]["unit_price"] is None
    assert rows[3]["nama_barang"] == "Barang Beda Konteks"
    assert rows[3]["id_barang"] == "item-other-scope"
    assert rows[3]["monthly_volumes"] == [0, 0, 4] + [0] * 9

    repeated_reference_item = {
        "master_barang_arkas_id": reference_ids["item-bounded"],
        "activity_name": "Kegiatan Berbeda",
        "explanation": "Rincian sama",
        "monthly_volumes": [1] + [0] * 11,
        "unit_price": 75,
    }
    distinct_rows = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {**repeated_reference_item, "activity_name": "Kegiatan A"},
                {**repeated_reference_item, "activity_name": "Kegiatan B"},
            ],
        },
    )
    assert distinct_rows.status_code == 200, distinct_rows.text
    assert distinct_rows.json()["item_count"] == 2

    different_units = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {
                    **repeated_reference_item,
                    "activity_name": "Kegiatan sama",
                    "unit": "buah",
                },
                {
                    **repeated_reference_item,
                    "activity_name": "Kegiatan sama",
                    "unit": "paket",
                },
            ],
        },
    )
    assert different_units.status_code == 200, different_units.text

    realized_and_remaining = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                repeated_reference_item,
                {
                    **repeated_reference_item,
                    "is_bku_realized": True,
                },
                {
                    **repeated_reference_item,
                    "is_bku_remainder": True,
                    "monthly_volumes": [0, 1] + [0] * 10,
                },
            ],
        },
    )
    assert realized_and_remaining.status_code == 200, realized_and_remaining.text
    assert realized_and_remaining.json()["item_count"] == 3

    same_items_different_explanations = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                repeated_reference_item,
                {
                    **repeated_reference_item,
                    "explanation": "Penjelasan kegiatan berbeda",
                },
            ],
        },
    )
    assert same_items_different_explanations.status_code == 400
    assert (
        "baris dengan kegiatan"
        in same_items_different_explanations.json()["detail"]
    )

    same_items_different_custom_names = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {**repeated_reference_item, "nama_barang_custom": "Nama A"},
                {**repeated_reference_item, "nama_barang_custom": "Nama B"},
            ],
        },
    )
    assert same_items_different_custom_names.status_code == 400

    removed_duplicate = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                repeated_reference_item,
                {
                    **repeated_reference_item,
                    "is_removed": True,
                    "monthly_volumes": [0] * 12,
                },
            ],
        },
    )
    assert removed_duplicate.status_code == 200, removed_duplicate.text
    assert removed_duplicate.json()["item_count"] == 2

    saved_removed_draft = spj_client.get(
        "/api/rkas/draft/items",
        params=base_payload,
    )
    assert saved_removed_draft.status_code == 200, saved_removed_draft.text
    assert any(item["is_removed"] for item in saved_removed_draft.json()["data"])

    invalid_removed_row = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_payload,
            "items": [
                {
                    **repeated_reference_item,
                    "is_removed": True,
                }
            ],
        },
    )
    assert invalid_removed_row.status_code == 400

    resynced_rkas = spj_client.post(
        "/api/rkas/sync",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOSP Reguler",
                    "budget_id": "budget-2026-1",
                    "items": [
                        {
                            "item_id": "rkas-item",
                            "month": 1,
                            "amount": 500000,
                            "unit": "peserta didik",
                        }
                    ],
                }
            ]
        },
    )
    assert resynced_rkas.status_code == 200, resynced_rkas.text
    reloaded_draft = spj_client.get(
        "/api/rkas/draft/items",
        params=base_payload,
    )
    assert reloaded_draft.status_code == 200, reloaded_draft.text
    assert reloaded_draft.json()["source_synced_after_draft"] is True
    assert not any(item["is_removed"] for item in reloaded_draft.json()["data"])


def test_rkas_sync_restores_matching_removed_draft_and_deletes_unmatched(spj_client):
    sync_payload = {
        "data": [
            {
                "fiscal_year": 2026,
                "source_fund_id": "1",
                "source_fund_name": "BOSP Reguler",
                "budget_id": "budget-2026-sync-restore",
                "items": [
                    {
                        "item_id": "arkas-keep",
                        "activity_code": "03.03",
                        "activity_name": "Pengadaan Buku",
                        "account_code": "5.2.05.01.01.0001",
                        "account_name": "Belanja Modal Buku",
                        "description": "Buku Koleksi",
                        "month": 7,
                        "volume": 1,
                        "unit": "Eksemplar",
                        "unit_price": 83100,
                        "amount": 83100,
                    },
                    {
                        "item_id": "arkas-gone",
                        "activity_code": "03.03",
                        "activity_name": "Pengadaan Buku",
                        "account_code": "5.2.05.01.01.0001",
                        "account_name": "Belanja Modal Buku",
                        "description": "Buku Lama",
                        "month": 7,
                        "volume": 2,
                        "unit": "Eksemplar",
                        "unit_price": 50000,
                        "amount": 100000,
                    },
                ],
            }
        ]
    }
    assert spj_client.post("/api/rkas/sync", json=sync_payload).status_code == 200

    base_params = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-2026-sync-restore",
    }
    saved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_params,
            "items": [
                {
                    "source_item_id": "arkas-keep",
                    "activity_code": "03.03",
                    "activity_name": "Pengadaan Buku",
                    "unit": "Eksemplar",
                    "monthly_volumes": [0] * 12,
                    "unit_price": 83100,
                    "is_removed": True,
                },
                {
                    "source_item_id": "arkas-gone",
                    "activity_code": "03.03",
                    "activity_name": "Pengadaan Buku",
                    "unit": "Eksemplar",
                    "monthly_volumes": [0] * 12,
                    "unit_price": 50000,
                    "is_removed": True,
                },
            ],
        },
    )
    assert saved.status_code == 200, saved.text

    resync_payload = {
        "data": [
            {
                **sync_payload["data"][0],
                "items": [sync_payload["data"][0]["items"][0]],
            }
        ]
    }
    assert spj_client.post("/api/rkas/sync", json=resync_payload).status_code == 200

    reloaded = spj_client.get("/api/rkas/draft/items", params=base_params)
    assert reloaded.status_code == 200, reloaded.text
    rows = reloaded.json()["data"]
    assert len(rows) == 1
    assert rows[0]["source_item_id"] == "arkas-keep"
    assert rows[0]["is_removed"] is False
    assert rows[0]["monthly_volumes"][6] == 1
    assert rows[0]["unit_price"] == 83100
    assert reloaded.json()["source_synced_after_draft"] is True


def test_rkas_sync_restores_zero_volume_corrupt_draft_and_preserves_blank_row(spj_client):
    sync_payload = {
        "data": [
            {
                "fiscal_year": 2026,
                "source_fund_id": "1",
                "source_fund_name": "BOSP Reguler",
                "budget_id": "budget-2026-zero-restore",
                "items": [
                    {
                        "item_id": "arkas-83100",
                        "activity_code": "03.03",
                        "activity_name": "Pengadaan  Buku",
                        "account_code": "5.2.05.01.01.0001",
                        "account_name": "Belanja Modal Buku",
                        "description": "Buku  Koleksi",
                        "month": 7,
                        "volume": 1,
                        "unit": "Eksemplar",
                        "unit_price": 83100,
                        "amount": 83100,
                    },
                ],
            }
        ]
    }
    assert spj_client.post("/api/rkas/sync", json=sync_payload).status_code == 200

    base_params = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-2026-zero-restore",
    }
    saved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_params,
            "items": [
                {
                    "source_item_id": "arkas-83100",
                    "activity_code": "03.03",
                    "activity_name": "Pengadaan Buku",
                    "explanation": "Buku Guru",
                    "nama_barang_custom": "Buku Paket",
                    "unit": "Eksemplar",
                    "monthly_volumes": [0] * 12,
                    "unit_price": 83100,
                    "is_removed": False,
                },
                {
                    "activity_code": "03.03",
                    "activity_name": "Draft Baru",
                    "nama_barang_custom": "Baris Manual Kosong",
                    "unit": "Eksemplar",
                    "monthly_volumes": [0] * 12,
                    "unit_price": 1000,
                    "is_removed": False,
                },
            ],
        },
    )
    assert saved.status_code == 200, saved.text

    assert spj_client.post("/api/rkas/sync", json=sync_payload).status_code == 200
    reloaded = spj_client.get("/api/rkas/draft/items", params=base_params)
    assert reloaded.status_code == 200, reloaded.text
    assert reloaded.json()["source_synced_after_draft"] is True
    rows = reloaded.json()["data"]
    assert len(rows) == 2
    restored = next(row for row in rows if row["source_item_id"] == "arkas-83100")
    assert restored["is_removed"] is False
    assert restored["monthly_volumes"][6] == 1
    assert restored["unit_price"] == 83100
    assert restored["explanation"] == "Buku Guru"
    assert restored["nama_barang_custom"] == "Buku Paket"
    manual = next(row for row in rows if row["nama_barang_custom"] == "Baris Manual Kosong")
    assert manual["monthly_volumes"] == [0] * 12


def test_rkas_sync_restores_removed_draft_by_whitespace_normalized_five_identity(spj_client):
    sync_payload = {
        "data": [
            {
                "fiscal_year": 2026,
                "source_fund_id": "1",
                "source_fund_name": "BOSP Reguler",
                "budget_id": "budget-2026-norm-restore",
                "items": [
                    {
                        "item_id": "arkas-new-id",
                        "activity_code": "03.03",
                        "activity_name": "Pengadaan  Buku",
                        "account_code": "5.2.05.01.01.0001",
                        "account_name": "Belanja Modal Buku",
                        "description": "Buku  Koleksi",
                        "month": 7,
                        "volume": 1,
                        "unit": "Eksemplar",
                        "unit_price": 83100,
                        "amount": 83100,
                    },
                ],
            }
        ]
    }
    assert spj_client.post("/api/rkas/sync", json=sync_payload).status_code == 200

    base_params = {
        "fiscal_year": 2026,
        "source_fund_id": "1",
        "budget_id": "budget-2026-norm-restore",
    }
    saved = spj_client.put(
        "/api/rkas/draft/items",
        json={
            **base_params,
            "items": [
                {
                    "source_item_id": "arkas-old-id",
                    "source_snapshot": {
                        "activity_name": "Pengadaan Buku",
                        "account_code": "5.2.05.01.01.0001",
                        "source_description": "Buku Koleksi",
                        "unit": "Eksemplar",
                        "unit_price": 83100,
                    },
                    "activity_code": "03.03",
                    "activity_name": "Pengadaan Buku",
                    "explanation": "Buku Guru",
                    "nama_barang_custom": "Buku Paket",
                    "unit": "Eksemplar",
                    "monthly_volumes": [0] * 12,
                    "unit_price": 83100,
                    "is_removed": True,
                },
            ],
        },
    )
    assert saved.status_code == 200, saved.text

    assert spj_client.post("/api/rkas/sync", json=sync_payload).status_code == 200
    reloaded = spj_client.get("/api/rkas/draft/items", params=base_params)
    assert reloaded.status_code == 200, reloaded.text
    assert reloaded.json()["source_synced_after_draft"] is True
    rows = reloaded.json()["data"]
    assert len(rows) == 1
    assert rows[0]["source_item_id"] == "arkas-new-id"
    assert rows[0]["is_removed"] is False
    assert rows[0]["monthly_volumes"][6] == 1
    assert rows[0]["explanation"] == "Buku Guru"
    assert rows[0]["nama_barang_custom"] == "Buku Paket"


def test_draft_rkas_bosp_rules_are_saved_per_school_type(spj_client):
    default_rules = spj_client.get(
        "/api/rkas/draft/bosp-rules",
        params={"school_type": "negeri"},
    )
    assert default_rules.status_code == 200
    assert default_rules.json()["components"] == [
        {
            "code": "01",
            "description": "",
            "minimum_percent": None,
            "maximum_percent": None,
            "subactivities": [],
        }
    ]

    saved = spj_client.put(
        "/api/rkas/draft/bosp-rules",
        json={
            "school_type": "negeri",
            "components": [
                {
                    "code": "01",
                    "description": "Penerimaan murid baru",
                    "minimum_percent": 5,
                    "maximum_percent": 20,
                    "subactivities": [
                        {
                            "activity_code": "03.01.01",
                            "minimum_percent": 1,
                            "maximum_percent": 5,
                        }
                    ],
                },
                {
                    "code": "03",
                    "description": "",
                    "minimum_percent": None,
                    "maximum_percent": None,
                },
            ],
        },
    )
    assert saved.status_code == 200, saved.text

    loaded_negeri = spj_client.get(
        "/api/rkas/draft/bosp-rules",
        params={"school_type": "negeri"},
    )
    assert loaded_negeri.json()["components"] == saved.json()["components"]
    loaded_swasta = spj_client.get(
        "/api/rkas/draft/bosp-rules",
        params={"school_type": "swasta"},
    )
    assert loaded_swasta.json()["components"] == default_rules.json()["components"]

    invalid_bounds = spj_client.put(
        "/api/rkas/draft/bosp-rules",
        json={
            "school_type": "swasta",
            "components": [
                {
                    "code": "01",
                    "minimum_percent": 30,
                    "maximum_percent": 20,
                }
            ],
        },
    )
    assert invalid_bounds.status_code == 400

    optional_subactivity_bounds = spj_client.put(
        "/api/rkas/draft/bosp-rules",
        json={
            "school_type": "swasta",
            "components": [
                {
                    "code": "01",
                    "subactivities": [
                        {
                            "activity_code": "03.01.01",
                        }
                    ],
                }
            ],
        },
    )
    assert optional_subactivity_bounds.status_code == 200
    assert optional_subactivity_bounds.json()["components"][0]["subactivities"] == [
        {
            "activity_code": "03.01.01",
            "minimum_percent": None,
            "maximum_percent": None,
        }
    ]

    reversed_subactivity_bounds = spj_client.put(
        "/api/rkas/draft/bosp-rules",
        json={
            "school_type": "swasta",
            "components": [
                {
                    "code": "01",
                    "subactivities": [
                        {
                            "activity_code": "03.01.01",
                            "minimum_percent": 15,
                            "maximum_percent": 10,
                        }
                    ],
                }
            ],
        },
    )
    assert reversed_subactivity_bounds.status_code == 400


def test_rkas_revision_label_decodes_arkas_revision_counter(spj_client):
    from main import format_rkas_revision

    assert format_rkas_revision(0) == "Awal"
    assert format_rkas_revision(100) == "Perubahan ke-1"
    assert format_rkas_revision(500) == "Perubahan ke-5"
    assert format_rkas_revision(103) == "Perubahan ke-1 / Pergeseran ke-3"


def test_draft_rkas_migration_allows_duplicate_reference_ids(tmp_path):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "c8d42f6a91e3_allow_draft_rkas_duplicate_references.py"
    )
    spec = importlib.util.spec_from_file_location(
        "draft_rkas_duplicate_migration",
        migration_path,
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(f"sqlite:///{tmp_path / 'draft-rkas-migration.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE draft_rkas_item (
                id INTEGER PRIMARY KEY,
                rkas_anggaran_id INTEGER NOT NULL,
                master_barang_arkas_id INTEGER NOT NULL,
                CONSTRAINT uq_draft_rkas_item_scope_reference
                    UNIQUE (rkas_anggaran_id, master_barang_arkas_id)
            )
            """
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        assert not any(
            constraint["name"] == "uq_draft_rkas_item_scope_reference"
            for constraint in inspect(connection).get_unique_constraints(
                "draft_rkas_item"
            )
        )
        connection.exec_driver_sql(
            "INSERT INTO draft_rkas_item (rkas_anggaran_id, master_barang_arkas_id) VALUES (1, 10)"
        )
        connection.exec_driver_sql(
            "INSERT INTO draft_rkas_item (rkas_anggaran_id, master_barang_arkas_id) VALUES (1, 10)"
        )
    engine.dispose()


def test_draft_rkas_activity_code_migration_adds_blank_code_to_existing_rows(
    tmp_path,
):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "d1e2f3a4b5c6_add_draft_rkas_activity_code.py"
    )
    spec = importlib.util.spec_from_file_location(
        "draft_rkas_activity_code_migration",
        migration_path,
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(
        f"sqlite:///{tmp_path / 'draft-rkas-activity-code-migration.db'}"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE draft_rkas_item (
                id INTEGER PRIMARY KEY,
                activity_name VARCHAR NOT NULL
            )
            """
        )
        connection.exec_driver_sql(
            "INSERT INTO draft_rkas_item (id, activity_name) VALUES (1, 'Kegiatan lama')"
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        assert "activity_code" in {
            column["name"]
            for column in inspect(connection).get_columns("draft_rkas_item")
        }
        assert connection.exec_driver_sql(
            "SELECT activity_code FROM draft_rkas_item WHERE id = 1"
        ).scalar_one() == ""
    engine.dispose()


def test_draft_rkas_unit_migration_adds_blank_unit_to_existing_rows(tmp_path):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "a4b7c8d9e0f1_add_draft_rkas_unit.py"
    )
    spec = importlib.util.spec_from_file_location(
        "draft_rkas_unit_migration",
        migration_path,
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(f"sqlite:///{tmp_path / 'draft-rkas-unit-migration.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE draft_rkas_item (
                id INTEGER PRIMARY KEY,
                activity_name VARCHAR NOT NULL
            )
            """
        )
        connection.exec_driver_sql(
            "INSERT INTO draft_rkas_item (id, activity_name) VALUES (1, 'Kegiatan lama')"
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        assert "unit" in {
            column["name"]
            for column in inspect(connection).get_columns("draft_rkas_item")
        }
        assert connection.exec_driver_sql(
            "SELECT unit FROM draft_rkas_item WHERE id = 1"
        ).scalar_one() == ""
    engine.dispose()


def test_draft_rkas_custom_item_name_migration_adds_blank_name_to_existing_rows(
    tmp_path,
):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "f2a6b8c0d4e1_add_draft_rkas_custom_item_name.py"
    )
    spec = importlib.util.spec_from_file_location(
        "draft_rkas_custom_item_name_migration",
        migration_path,
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(
        f"sqlite:///{tmp_path / 'draft-rkas-custom-item-name-migration.db'}"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE draft_rkas_item (
                id INTEGER PRIMARY KEY,
                activity_name VARCHAR NOT NULL
            )
            """
        )
        connection.exec_driver_sql(
            "INSERT INTO draft_rkas_item (id, activity_name) VALUES (1, 'Kegiatan lama')"
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        assert "nama_barang_custom" in {
            column["name"]
            for column in inspect(connection).get_columns("draft_rkas_item")
        }
        assert connection.exec_driver_sql(
            "SELECT nama_barang_custom FROM draft_rkas_item WHERE id = 1"
        ).scalar_one() == ""
    engine.dispose()


def test_draft_rkas_reference_migration_allows_null_reference_ids(tmp_path):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "e7c4a9d2b613_allow_draft_rkas_items_without_reference.py"
    )
    spec = importlib.util.spec_from_file_location(
        "draft_rkas_nullable_reference_migration",
        migration_path,
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(
        f"sqlite:///{tmp_path / 'draft-rkas-nullable-reference-migration.db'}"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE master_barang_arkas (id INTEGER PRIMARY KEY)"
        )
        connection.exec_driver_sql(
            """
            CREATE TABLE draft_rkas_item (
                id INTEGER PRIMARY KEY,
                master_barang_arkas_id INTEGER NOT NULL,
                FOREIGN KEY(master_barang_arkas_id)
                    REFERENCES master_barang_arkas(id) ON DELETE RESTRICT
            )
            """
        )
        connection.exec_driver_sql(
            "INSERT INTO master_barang_arkas (id) VALUES (1)"
        )
        connection.exec_driver_sql(
            "INSERT INTO draft_rkas_item (id, master_barang_arkas_id) VALUES (1, 1)"
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        reference_column = next(
            column
            for column in inspect(connection).get_columns("draft_rkas_item")
            if column["name"] == "master_barang_arkas_id"
        )
        assert reference_column["nullable"] is True
        connection.exec_driver_sql(
            "INSERT INTO draft_rkas_item (id, master_barang_arkas_id) VALUES (2, NULL)"
        )
    engine.dispose()


def test_draft_rkas_source_snapshot_migration_adds_nullable_json_column(tmp_path):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "f15a2c9e6d30_add_draft_rkas_source_snapshot.py"
    )
    spec = importlib.util.spec_from_file_location(
        "draft_rkas_source_snapshot_migration",
        migration_path,
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(
        f"sqlite:///{tmp_path / 'draft-rkas-source-snapshot-migration.db'}"
    )
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE draft_rkas_item (id INTEGER PRIMARY KEY)"
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        source_snapshot_column = next(
            column
            for column in inspect(connection).get_columns("draft_rkas_item")
            if column["name"] == "source_snapshot"
        )
        assert source_snapshot_column["nullable"] is True
    engine.dispose()


def test_rkas_monthly_uniqueness_migration_allows_duplicate_source_rows(tmp_path):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "d8f4a2c91b63_allow_duplicate_rkas_month_items.py"
    )
    spec = importlib.util.spec_from_file_location("rkas_item_migration", migration_path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(f"sqlite:///{tmp_path / 'rkas-migration.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE rkas_item (
                id INTEGER PRIMARY KEY,
                rkas_anggaran_id INTEGER NOT NULL,
                item_id VARCHAR NOT NULL,
                month INTEGER NOT NULL,
                CONSTRAINT uq_rkas_item_scope_month
                    UNIQUE (rkas_anggaran_id, item_id, month)
            )
            """
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        assert not any(
            constraint["name"] == "uq_rkas_item_scope_month"
            for constraint in inspect(connection).get_unique_constraints("rkas_item")
        )
        connection.exec_driver_sql(
            "INSERT INTO rkas_item (rkas_anggaran_id, item_id, month) VALUES (1, 'same-item', 5)"
        )
        connection.exec_driver_sql(
            "INSERT INTO rkas_item (rkas_anggaran_id, item_id, month) VALUES (1, 'same-item', 5)"
        )
    engine.dispose()


def test_rkas_deduplication_migration_keeps_one_row_per_month(tmp_path):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect
    from sqlalchemy.exc import IntegrityError

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "e3a6c81d2f50_deduplicate_rkas_items.py"
    )
    spec = importlib.util.spec_from_file_location("rkas_dedup_migration", migration_path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(f"sqlite:///{tmp_path / 'rkas-dedup-migration.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            """
            CREATE TABLE rkas_item (
                id INTEGER PRIMARY KEY,
                rkas_anggaran_id INTEGER NOT NULL,
                item_id VARCHAR NOT NULL,
                month INTEGER NOT NULL,
                amount FLOAT NOT NULL
            )
            """
        )
        connection.exec_driver_sql(
            """
            INSERT INTO rkas_item
                (id, rkas_anggaran_id, item_id, month, amount)
            VALUES
                (1, 10, 'same-item', 5, 100),
                (2, 10, 'same-item', 5, 200),
                (3, 10, 'same-item', 6, 300)
            """
        )
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        assert connection.exec_driver_sql(
            "SELECT month, amount FROM rkas_item ORDER BY month"
        ).all() == [(5, 200.0), (6, 300.0)]
        assert any(
            constraint["column_names"] == ["rkas_anggaran_id", "item_id", "month"]
            for constraint in inspect(connection).get_unique_constraints("rkas_item")
        )
        with pytest.raises(IntegrityError):
            connection.exec_driver_sql(
                """
                INSERT INTO rkas_item
                    (rkas_anggaran_id, item_id, month, amount)
                VALUES (10, 'same-item', 5, 999)
                """
            )
    engine.dispose()


def test_arkas_item_references_are_saved_and_upserted_by_account_and_item(spj_client):
    payload = {
        "data": [
            {
                "fiscal_year": 2026,
                "source_fund_id": "1",
                "source_fund_name": "BOSP Reguler",
                "kode_rekening": "5.1.02.01",
                "id_barang": "item-001",
                "nama_barang": "Kertas A4",
                "satuan": "rim",
                "harga_terendah": 45000,
                "harga_tertinggi": 60000,
            },
            {
                "fiscal_year": 2026,
                "source_fund_id": "1",
                "source_fund_name": "BOSP Reguler",
                "kode_rekening": "5.2.02.01",
                "id_barang": "item-001",
                "nama_barang": "Kertas A4",
                "satuan": "rim",
                "harga_terendah": 45000,
                "harga_tertinggi": 60000,
            },
        ]
    }

    synced = spj_client.post("/api/master-barang-arkas/sync-arkas", json=payload)
    assert synced.status_code == 200, synced.text
    assert synced.json()["created_count"] == 2

    update = {
        **payload,
        "data": [
            {
                **payload["data"][0],
                "harga_terendah": 50000,
            }
        ],
    }
    synced_again = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json=update,
    )
    assert synced_again.status_code == 200, synced_again.text
    assert synced_again.json()["updated_count"] == 1

    response = spj_client.get(
        "/api/master-barang-arkas",
        params={"fiscal_year": "2026", "source_fund_id": "1"},
    )
    assert response.status_code == 200, response.text
    rows = response.json()["data"]
    assert len(rows) == 2
    assert {
        (row["kode_rekening"], row["id_barang"])
        for row in rows
    } == {
        ("5.1.02.01", "item-001"),
        ("5.2.02.01", "item-001"),
    }
    assert next(row for row in rows if row["kode_rekening"] == "5.1.02.01")[
        "harga_terendah"
    ] == 50000


def test_master_barang_latest_scope_returns_only_latest_references(spj_client):
    for fiscal_year, source_fund_id, item_id in [
        (2026, "fund-1", "older-item"),
        (2027, "fund-2", "latest-item"),
    ]:
        response = spj_client.post(
            "/api/master-barang-arkas/sync-arkas",
            json={
                "data": [
                    {
                        "fiscal_year": fiscal_year,
                        "source_fund_id": source_fund_id,
                        "source_fund_name": "BOS Reguler",
                        "kode_rekening": "5.1.02.01",
                        "id_barang": item_id,
                        "nama_barang": item_id,
                        "satuan": "Unit",
                    }
                ]
            },
        )
        assert response.status_code == 200, response.text

    latest = spj_client.get(
        "/api/master-barang-arkas",
        params={"latest_scope": "true"},
    )
    assert latest.status_code == 200, latest.text
    result = latest.json()
    assert [item["id_barang"] for item in result["data"]] == ["latest-item"]
    assert result["scopes"] == [
        {
            "fiscal_year": 2027,
            "source_fund_id": "fund-2",
            "source_fund_name": "BOS Reguler",
        },
        {
            "fiscal_year": 2026,
            "source_fund_id": "fund-1",
            "source_fund_name": "BOS Reguler",
        },
    ]


def test_arkas_item_reference_sync_rejects_mixed_scope(spj_client):
    response = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "id_barang": "item-001",
                    "nama_barang": "Barang A",
                },
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "2",
                    "id_barang": "item-002",
                    "nama_barang": "Barang B",
                },
            ]
        },
    )
    assert response.status_code == 400


def test_arkas_item_reference_sync_handles_multiple_insert_batches(spj_client):
    response = spj_client.post(
        "/api/master-barang-arkas/sync-arkas",
        json={
            "data": [
                {
                    "fiscal_year": 2026,
                    "source_fund_id": "1",
                    "source_fund_name": "BOSP Reguler",
                    "kode_rekening": "5.1.02.01",
                    "id_barang": f"item-{index}",
                    "nama_barang": f"Barang {index}",
                    "satuan": "buah",
                    "harga_terendah": 1000,
                    "harga_tertinggi": 2000,
                }
                for index in range(1001)
            ]
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["created_count"] == 1001
    assert response.json()["total"] == 1001


def test_master_barang_arkas_migration_creates_scoped_unique_table(tmp_path):
    import importlib.util

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect
    from sqlalchemy.exc import IntegrityError

    migration_path = (
        BACKEND_DIR
        / "alembic"
        / "versions"
        / "f4b7c92d1a63_add_master_barang_arkas.py"
    )
    spec = importlib.util.spec_from_file_location(
        "master_barang_arkas_migration",
        migration_path,
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    engine = create_engine(f"sqlite:///{tmp_path / 'master-barang-migration.db'}")
    with engine.begin() as connection:
        context = MigrationContext.configure(connection)
        with Operations.context(context):
            migration.upgrade()

        assert "master_barang_arkas" in inspect(connection).get_table_names()
        assert any(
            constraint["name"] == "uq_master_barang_arkas_scope_item"
            for constraint in inspect(connection).get_unique_constraints(
                "master_barang_arkas"
            )
        )
        connection.exec_driver_sql(
            """
            INSERT INTO master_barang_arkas
                (fiscal_year, source_fund_id, source_fund_name, kode_rekening,
                 id_barang, nama_barang, satuan)
            VALUES (2026, '1', 'BOSP', '5.1', 'item-1', 'Barang', 'buah')
            """
        )
        with pytest.raises(IntegrityError):
            connection.exec_driver_sql(
                """
                INSERT INTO master_barang_arkas
                    (fiscal_year, source_fund_id, source_fund_name, kode_rekening,
                     id_barang, nama_barang, satuan)
                VALUES (2026, '1', 'BOSP', '5.1', 'item-1', 'Barang', 'buah')
                """
            )
    engine.dispose()


def test_rekap_belanja_excel_exports_selected_spj_by_kwitansi_number(spj_client):
    from io import BytesIO

    import openpyxl
    from sqlalchemy import select
    from models import Kwitansi, Transaksi

    async def add_earlier_receipt():
        async with spj_client.test_session_maker() as session:
            receipt = Kwitansi(
                nomor_kwitansi="999/KW/SPJ/X/2026",
                no_bukti="BKT-999",
                kode_kegiatan="K-01",
                nama_kegiatan="Pengadaan Kertas",
                tanggal="2026-10-30",
                thp="Tahap I",
                tahun="2026",
                jumlah=200000,
                foto_bukti="[]",
            )
            session.add(receipt)
            session.add(Transaksi(
                tanggal="2026-10-30",
                kode_kegiatan="K-01",
                kode_rekening="5.2.1.01.01",
                no_bukti="BKT-999",
                uraian="Kertas A4",
                volume=2,
                satuan="rim",
                harga_satuan=100000,
                penerimaan=0,
                pengeluaran=200000,
                saldo=0,
            ))
            await session.commit()
            return receipt.id

    earlier_id = asyncio.run(add_earlier_receipt())
    response = spj_client.post(
        "/api/rekap-belanja/export-excel",
        json={"kwitansi_ids": [1, earlier_id]},
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )

    workbook = openpyxl.load_workbook(BytesIO(response.content), data_only=True)
    sheet = workbook["Rekap Belanja"]
    assert sheet["A1"].value == "No. Urut"
    assert sheet["J1"].value == "Jumlah Harga"
    assert sheet["J2"].value == "Sesuai Nota/Kwitansi\n(Rp)"
    assert sheet["C4"].value == "2026-11-05"
    assert sheet["D4"].value == "001/KW/SPJ/XI/2026"
    assert sheet["E4"].value == "Belanja ATK"
    assert sheet["E5"].value == "Pulpen 1 lusin"
    assert sheet["D6"].value == "999/KW/SPJ/X/2026"
    assert sheet["E6"].value == "Pengadaan Kertas"
    assert sheet["E7"].value == "Kertas A4"
    assert sheet["A4"].value == 1
    assert sheet["A7"].value == 4
    assert sheet.freeze_panes == "A4"


def test_rekap_belanja_excel_limits_items_to_selected_rekap_transactions(spj_client):
    from io import BytesIO

    import openpyxl
    from models import Kwitansi, Transaksi

    async def add_receipt_with_multiple_accounts():
        async with spj_client.test_session_maker() as session:
            receipt = Kwitansi(
                nomor_kwitansi="005/KW/SPJ/IX/2026",
                no_bukti="BKT-005",
                kode_kegiatan="K-01",
                nama_kegiatan="Belanja Campuran",
                tanggal="2026-09-10",
                thp="THP I",
                tahun="2026",
                jumlah=300,
                foto_bukti="[]",
            )
            selected = Transaksi(
                tanggal="2026-09-10",
                kode_rekening="5.2.1.01.01",
                no_bukti="BKT-005",
                uraian="Barang pada uraian terpilih",
                volume=1,
                satuan="buah",
                harga_satuan=100,
                pengeluaran=100,
            )
            unselected = Transaksi(
                tanggal="2026-09-10",
                kode_rekening="5.2.1.02.01",
                no_bukti="BKT-005",
                uraian="Barang pada uraian lain",
                volume=2,
                satuan="buah",
                harga_satuan=100,
                pengeluaran=200,
            )
            session.add_all([receipt, selected, unselected])
            await session.commit()
            return receipt.id, selected.id

    receipt_id, selected_transaction_id = asyncio.run(
        add_receipt_with_multiple_accounts()
    )
    response = spj_client.post(
        "/api/rekap-belanja/export-excel",
        json={
            "kwitansi_ids": [receipt_id],
            "transaksi_ids": [selected_transaction_id],
        },
    )

    assert response.status_code == 200, response.text
    sheet = openpyxl.load_workbook(BytesIO(response.content), data_only=True)[
        "Rekap Belanja"
    ]
    assert sheet["D4"].value == "005/KW/SPJ/IX/2026"
    assert sheet["E5"].value == "Barang pada uraian terpilih"
    assert sheet["J4"].value == 100
    assert sheet.max_row == 5


def test_rekap_belanja_excel_uses_natural_kwitansi_number_order(spj_client):
    from io import BytesIO

    import openpyxl
    from models import Kwitansi, Transaksi

    async def add_receipts():
        async with spj_client.test_session_maker() as session:
            later_number = Kwitansi(
                nomor_kwitansi="BPU104/01/THP II/2026",
                no_bukti="BPU104",
                kode_kegiatan="K-01",
                nama_kegiatan="Belanja dengan nomor 104",
                tanggal="2026-07-01",
                thp="THP II",
                tahun="2026",
                jumlah=100,
                foto_bukti="[]",
            )
            earlier_number = Kwitansi(
                nomor_kwitansi="BPU63/01/THP II/2026",
                no_bukti="BPU63",
                kode_kegiatan="K-01",
                nama_kegiatan="Belanja dengan nomor 63",
                tanggal="2026-09-01",
                thp="THP II",
                tahun="2026",
                jumlah=200,
                foto_bukti="[]",
            )
            session.add_all([
                later_number,
                earlier_number,
                Transaksi(
                    tanggal="2026-07-01",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BPU104",
                    uraian="Barang BPU104",
                    volume=1,
                    satuan="buah",
                    harga_satuan=100,
                    pengeluaran=100,
                ),
                Transaksi(
                    tanggal="2026-09-01",
                    kode_rekening="5.2.1.01.01",
                    no_bukti="BPU63",
                    uraian="Barang BPU63",
                    volume=1,
                    satuan="buah",
                    harga_satuan=200,
                    pengeluaran=200,
                ),
            ])
            await session.commit()
            return later_number.id, earlier_number.id

    later_id, earlier_id = asyncio.run(add_receipts())
    response = spj_client.post(
        "/api/rekap-belanja/export-excel",
        json={"kwitansi_ids": [later_id, earlier_id]},
    )

    assert response.status_code == 200, response.text
    sheet = openpyxl.load_workbook(BytesIO(response.content), data_only=True)[
        "Rekap Belanja"
    ]
    assert sheet["D4"].value == "BPU63/01/THP II/2026"
    assert sheet["D6"].value == "BPU104/01/THP II/2026"
