from datetime import datetime

from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKey, Integer, JSON, LargeBinary, String, Text, UniqueConstraint

from database import Base


class Transaksi(Base):
    """Data transaksi buku kas yang terhubung ke kegiatan dan bukti."""

    __tablename__ = "transaksi"

    id = Column(Integer, primary_key=True, index=True)
    tanggal = Column(String, nullable=False)
    kode_kegiatan = Column(String, default="")
    kode_rekening = Column(String, default="")
    no_bukti = Column(String, nullable=False)
    uraian = Column(String, nullable=False, default="")
    volume = Column(Float, nullable=False, default=0)
    satuan = Column(String, nullable=False, default="")
    harga_satuan = Column(Float, nullable=False, default=0)
    nama_toko = Column(String, nullable=False, default="")
    alamat_toko = Column(String, nullable=False, default="")
    no_telp_toko = Column(String, nullable=False, default="")
    npwp_toko = Column(String, nullable=False, default="")
    no_nota = Column(String, nullable=False, default="")
    tanggal_nota = Column(String, nullable=False, default="")
    fiscal_year = Column(Integer, nullable=True)
    source_fund_id = Column(String, nullable=True)
    source_fund_name = Column(String, nullable=True)
    budget_id = Column(String, nullable=True)
    budget_name = Column(String, nullable=True)
    arkas_item_id = Column(String, nullable=True)
    arkas_updated_at = Column(String, nullable=True)
    penerimaan = Column(Float, default=0)
    pengeluaran = Column(Float, default=0)
    saldo = Column(Float, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class RekapPajak(Base):
    """Salinan lokal rekap pajak yang disinkronkan dari database ARKAS."""

    __tablename__ = "rekap_pajak"
    __table_args__ = (
        UniqueConstraint(
            "fiscal_year",
            "source_fund_id",
            "budget_id",
            "no_bukti",
            "jenis_pajak",
            name="uq_rekap_pajak_scope_receipt_type",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    arkas_id = Column(String, nullable=True)
    tanggal = Column(String, nullable=False, default="")
    no_bukti = Column(String, nullable=False)
    uraian = Column(String, nullable=False, default="")
    jenis_pajak = Column(String, nullable=False)
    persentase_pajak = Column(Float, nullable=True)
    nominal_pajak = Column(Float, nullable=False, default=0)
    nominal_wajib_disetor = Column(Float, nullable=False, default=0)
    ntpn = Column(String, nullable=False, default="")
    fiscal_year = Column(Integer, nullable=True)
    source_fund_id = Column(String, nullable=True)
    source_fund_name = Column(String, nullable=True)
    budget_id = Column(String, nullable=True)
    budget_name = Column(String, nullable=True)
    arkas_updated_at = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Pengaturan(Base):
    """Pengaturan umum sekolah yang dipakai sebagai data identitas bawaan."""

    __tablename__ = "pengaturan"

    id = Column(Integer, primary_key=True, index=True)
    nama_pemda = Column(String, default="")
    logo_pemda = Column(String, default="")
    logo_sekolah = Column(String, default="")
    nama_sekolah = Column(String, default="")
    nama_kepala_sekolah = Column(String, default="")
    nip_kepala_sekolah = Column(String, default="")
    nama_bendahara = Column(String, default="")
    nip_bendahara = Column(String, default="")
    nama_pengurus_barang = Column(String, default="")
    nip_pengurus_barang = Column(String, default="")
    alamat_sekolah = Column(String, default="")
    tempat_surat = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class PrivateUploadArchive(Base):
    """Arsip terenkripsi untuk file upload lama yang tidak lagi direferensikan."""

    __tablename__ = "private_upload_archive"

    relative_path = Column(String, primary_key=True)
    contents = Column(LargeBinary, nullable=False)


class IdentitasPeriode(Base):
    """Identitas satuan pendidikan per periode waktu.

    Menyatukan data kop/letterhead (pemda, nama satuan pendidikan, alamat,
    tempat surat, logo) dengan data pejabat (kepala sekolah, bendahara,
    pengurus barang) dalam satu entri yang berlaku antara ``tanggal_awal``
    dan ``tanggal_akhir``. Beberapa entri dapat dibuat agar nama satuan
    pendidikan, pejabat, maupun logo otomatis menyesuaikan diri ketika ada
    perubahan antar periode (misal ganti kepala sekolah atau rename sekolah).
    """
    __tablename__ = "identitas_periode"

    id = Column(Integer, primary_key=True, index=True)
    # --- Periode keberlakuan ---
    tanggal_awal = Column(String, nullable=False, default="")  # ISO yyyy-mm-dd
    tanggal_akhir = Column(String, nullable=True, default="")  # kosong = masih berlaku
    label = Column(String, default="")  # nama periode (opsional)
    is_active = Column(Boolean, default=True)
    # --- Kop / letterhead ---
    nama_pemda = Column(String, default="")
    nama_sekolah = Column(String, default="")
    alamat_sekolah = Column(String, default="")
    tempat_surat = Column(String, default="")
    logo_pemda = Column(String, default="")  # base64 data URI
    logo_sekolah = Column(String, default="")  # base64 data URI
    # --- Pejabat penanda tangan ---
    nama_kepala_sekolah = Column(String, default="")
    nip_kepala_sekolah = Column(String, default="")
    nama_bendahara = Column(String, default="")
    nip_bendahara = Column(String, default="")
    nama_pengurus_barang = Column(String, default="")
    nip_pengurus_barang = Column(String, default="")
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class MasterKegiatan(Base):
    """Daftar kode dan nama kegiatan yang dapat dipilih pada transaksi."""

    __tablename__ = "master_kegiatan"

    id = Column(Integer, primary_key=True, index=True)
    kode_kegiatan = Column(String, unique=True, nullable=False)
    nama_kegiatan = Column(String, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class MasterKegiatanArkas(Base):
    """Kode kegiatan ARKAS yang berlaku pada tahun dan sumber dana tertentu."""

    __tablename__ = "master_kegiatan_arkas"
    __table_args__ = (
        UniqueConstraint(
            "fiscal_year",
            "source_fund_id",
            "kode_kegiatan",
            name="uq_master_kegiatan_arkas_scope_code",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    fiscal_year = Column(Integer, nullable=False)
    source_fund_id = Column(String, nullable=False, default="")
    source_fund_name = Column(String, nullable=False, default="")
    budget_id = Column(String, nullable=True)
    budget_name = Column(String, nullable=True)
    kode_kegiatan = Column(String, nullable=False)
    nama_kegiatan = Column(String, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class MasterBarangArkas(Base):
    """Referensi barang ARKAS yang disalin per tahun dan sumber dana."""

    __tablename__ = "master_barang_arkas"
    __table_args__ = (
        UniqueConstraint(
            "fiscal_year",
            "source_fund_id",
            "kode_rekening",
            "id_barang",
            name="uq_master_barang_arkas_scope_item",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    fiscal_year = Column(Integer, nullable=False)
    source_fund_id = Column(String, nullable=False, default="")
    source_fund_name = Column(String, nullable=False, default="")
    kode_rekening = Column(String, nullable=False, default="")
    id_barang = Column(String, nullable=False)
    nama_barang = Column(String, nullable=False)
    satuan = Column(String, nullable=False, default="")
    harga_terendah = Column(Float, nullable=True)
    harga_tertinggi = Column(Float, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class RkasAnggaran(Base):
    """Konteks RKAS yang disalin dari ARKAS ke database aplikasi."""

    __tablename__ = "rkas_anggaran"
    __table_args__ = (
        UniqueConstraint(
            "fiscal_year",
            "source_fund_id",
            "budget_id",
            name="uq_rkas_anggaran_scope",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    fiscal_year = Column(Integer, nullable=False)
    source_fund_id = Column(String, nullable=False)
    source_fund_name = Column(String, nullable=False, default="")
    budget_id = Column(String, nullable=False)
    revision = Column(Integer, nullable=False, default=0)
    pagu = Column(Float, nullable=False, default=0)
    is_active = Column(Boolean, nullable=True)
    synced_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class RkasItem(Base):
    """Rincian bulanan RKAS yang disimpan secara lokal."""

    __tablename__ = "rkas_item"
    __table_args__ = (
        UniqueConstraint(
            "rkas_anggaran_id",
            "item_id",
            "month",
            name="uq_rkas_item_scope_month",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    rkas_anggaran_id = Column(
        Integer, ForeignKey("rkas_anggaran.id", ondelete="CASCADE"), nullable=False, index=True
    )
    item_id = Column(String, nullable=False)
    id_barang = Column(String, nullable=True)
    annual_volume = Column(Float, nullable=True)
    annual_amount = Column(Float, nullable=True)
    activity_code = Column(String, nullable=False, default="")
    activity_name = Column(String, nullable=False, default="")
    account_code = Column(String, nullable=False, default="")
    account_name = Column(String, nullable=False, default="")
    description = Column(Text, nullable=False, default="")
    month = Column(Integer, nullable=False)
    volume = Column(Float, nullable=False, default=0)
    unit = Column(String, nullable=False, default="")
    unit_price = Column(Float, nullable=False, default=0)
    amount = Column(Float, nullable=False, default=0)
    synced_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class DraftRkasItem(Base):
    """Draft belanja yang dapat ditautkan ke referensi ARKAS."""

    __tablename__ = "draft_rkas_item"

    id = Column(Integer, primary_key=True, index=True)
    rkas_anggaran_id = Column(
        Integer, ForeignKey("rkas_anggaran.id", ondelete="CASCADE"), nullable=False, index=True
    )
    master_barang_arkas_id = Column(
        Integer, ForeignKey("master_barang_arkas.id", ondelete="RESTRICT"), nullable=True
    )
    source_item_id = Column(String, nullable=True)
    source_snapshot = Column(JSON, nullable=True)
    activity_code = Column(String, nullable=False, default="")
    activity_name = Column(String, nullable=False, default="")
    nama_barang_custom = Column(Text, nullable=False, default="")
    unit = Column(String, nullable=False, default="")
    explanation = Column(Text, nullable=False, default="")
    monthly_volumes = Column(JSON, nullable=False, default=list)
    unit_price = Column(Float, nullable=True)
    is_removed = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class DraftRkasBospRules(Base):
    """Ketentuan rekap BOSP yang dapat disesuaikan untuk tiap jenis sekolah."""

    __tablename__ = "draft_rkas_bosp_rules"

    school_type = Column(String, primary_key=True)
    components = Column(JSON, nullable=False, default=list)


class MasterRekeningBelanja(Base):
    """Master kode rekening dan atribut pengelompokan belanja."""

    __tablename__ = "master_rekening_belanja"

    id = Column(Integer, primary_key=True, index=True)
    kode_rekening_belanja = Column(String, unique=True, nullable=False)
    nama_rekening_belanja = Column(String, nullable=False)
    rekap_rekening_belanja = Column(String, default="")
    nilai_kapitalisasi_belanja = Column(Float, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Kwitansi(Base):
    """Data kwitansi beserta referensi foto dan lampiran SPJ dalam format JSON."""

    __tablename__ = "kwitansi"

    id = Column(Integer, primary_key=True, index=True)
    nomor_kwitansi = Column(String, unique=True, nullable=False)
    no_bukti = Column(String, nullable=False)
    kode_kegiatan = Column(String, default="")
    nama_kegiatan = Column(String, default="")
    tanggal = Column(String, nullable=False)
    thp = Column(String, default="")
    tahun = Column(String, default="")
    jumlah = Column(Float, default=0)
    tanggal_nota = Column(String, default="")
    no_bast = Column(String, default="")
    nama_toko = Column(String, default="")
    npwp_toko = Column(String, default="")
    alamat_toko = Column(String, default="")
    no_telp_toko = Column(String, default="")
    no_nota = Column(String, default="")
    fiscal_year = Column(Integer, nullable=True)
    source_fund_id = Column(String, nullable=True)
    source_fund_name = Column(String, nullable=True)
    budget_id = Column(String, nullable=True)
    budget_name = Column(String, nullable=True)
    foto_bukti = Column(
        Text,
        default="[]",
        nullable=False,
        comment="List path foto bukti (JSON array)",
    )
    jenis_belanja = Column(String, nullable=False, default="umum")
    data_lampiran = Column(Text, nullable=False, default="{}")
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
