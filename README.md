# Aplikasi SPJ BOSP

**Sistem Informasi Pertanggungjawaban Dana Bantuan Operasional Satuan Pendidikan**

Aplikasi desktop untuk membantu sekolah mengelola data transaksi BOSP, menyiapkan dokumen pendukung SPJ, dan membuat rekap belanja.

> **Penting:** Aplikasi ini merupakan alat bantu untuk pengelolaan dan pemberkasan internal. Aplikasi ini **bukan pengganti ARKAS** dan tidak menggantikan kewajiban pelaporan melalui sistem resmi yang berlaku.

## Daftar Isi

- [Fitur](#fitur)
- [Panduan Pengguna](#panduan-pengguna)
  - [Instalasi](#instalasi)
  - [Mulai Cepat](#mulai-cepat)
  - [Indeks Menu](#indeks-menu)
  - [Petunjuk per Menu](#petunjuk-per-menu)
  - [Gambar dengan AI](#gambar-dengan-ai)
  - [Catatan Sinkronisasi dan Data](#catatan-sinkronisasi-dan-data)
- [Panduan Pengembang](#panduan-pengembang)
- [Struktur Proyek](#struktur-proyek)
- [Lisensi](#lisensi)

## Fitur

- Sinkronisasi referensi kegiatan, referensi barang, RKAS, rekap pajak, dan transaksi BPU langsung dari database ARKAS (dibaca tanpa mengubah database ARKAS).
- Atur identitas satuan pendidikan, kop surat, logo, dan pejabat penanda tangan berdasarkan periode tanggal berlaku.
- Pembaruan otomatis lewat GitHub Releases pada aplikasi yang sudah terinstal.
- Kelola perencanaan Draft RKAS, data RKAS, transaksi BKU, SPJ, pajak, dan rekap belanja dengan filter tahun anggaran dan sumber dana; beberapa menu juga memfilter anggaran.
- Impor referensi rekening belanja dari Excel, serta ekspor referensi kegiatan dan barang ke Excel.
- Lengkapi data transaksi SPJ, dokumen pendukung, dan foto; pratinjau, unduh, atau cetak dokumen yang tersedia.
- Buat rekap belanja per tahap atau tahun, unduh hasil menggunakan template Excel, serta ekspor SPJ terpilih untuk laporan aset.
- Buat gambar pendukung dengan penyedia AI yang dikonfigurasi pengguna.

## Panduan Pengguna

### Instalasi

1. Buka halaman [Releases](https://github.com/rofiq2774/Aplikasi-SPJ-BOSP-v2/releases) dan unduh installer versi terbaru.
2. Jika diperlukan, unduh file pendukung dari [repository proyek](https://github.com/rofiq2774/Aplikasi-SPJ-BOSP-v2):
   - `master_rekening.xlsx`
   - `contoh_template_rekap_belanja.xlsx` sebagai contoh format template rekap belanja.
3. Jalankan installer dan ikuti petunjuk di layar sampai selesai.
4. Buka aplikasi. Di menu **Identitas Satuan Pendidikan**, buat periode identitas pertama, isi kop surat dan data pejabat, lalu simpan.

> Installer rilis ditujukan untuk pengguna Windows. Pengguna tidak perlu memasang Python atau Node.js untuk menjalankan aplikasi yang sudah terinstal.

### Mulai cepat

1. **Siapkan identitas.** Tambahkan periode identitas dengan kop, logo, dan data pejabat yang berlaku.
2. **Pilih sumber ARKAS.** Gunakan **Ubah Lokasi Database ARKAS**. Aplikasi desktop perlu dijalankan untuk membaca database tersebut.
3. **Sinkronkan referensi dan RKAS.** Ambil referensi kegiatan/barang yang diperlukan, lalu sinkronkan RKAS agar anggaran tersedia.
4. **Sinkronkan BKU.** Di **Data BKU**, pilih tahun, sumber dana, anggaran, serta cara menangani transaksi yang sudah ada.
5. **Lengkapi dan periksa SPJ.** Buka **Daftar SPJ**, lengkapi data dan lampiran, lalu periksa preview.
6. **Unduh atau rekap.** Unduh PDF SPJ yang sudah bernomor, cetak, atau ekspor rekap menggunakan template Excel.

### Menu aplikasi

Menu di sidebar dibagi menjadi bagian transaksi dan sistem. Tombol di sidebar dapat dilipat dari topbar. Kolom pencarian berlaku untuk menu yang menampilkan tabel; saat berpindah menu, kata pencarian direset.

#### Indeks menu

| Menu | Kegunaan |
| --- | --- |
| [Identitas Satuan Pendidikan](#identitas-satuan-pendidikan) | Mengatur kop, logo, pejabat, dan periode berlakunya. |
| [Referensi Kegiatan](#referensi-kegiatan) | Menyinkronkan, mencari, menghapus, dan mengekspor kegiatan. |
| [Referensi Barang](#referensi-barang) | Menyinkronkan dan mengekspor barang/jasa dari ARKAS. |
| [Rekening Belanja](#rekening-belanja) | Mengimpor dan mengelola referensi rekening dari Excel. |
| [Draft RKAS](#draft-rkas) | Menyusun rincian rencana belanja dan meninjau pagu. |
| [RKAS](#rkas) | Meninjau anggaran tersinkron menurut revisi, tahun, tahap, atau bulan. |
| [Upload BKU](#upload-bku) | Saat ini dinonaktifkan; gunakan sinkronisasi di Data BKU. |
| [Data BKU](#data-bku) | Menampilkan, menyaring, menyinkronkan, dan menghapus transaksi BKU. |
| [Daftar SPJ](#daftar-spj) | Melengkapi transaksi, melihat preview, mengunduh PDF, dan mencetak. |
| [Rekap Pajak](#rekap-pajak) | Meninjau data pajak dan menyinkronkan data terkait dari ARKAS. |
| [Rekap Belanja](#rekap-belanja) | Membuat rekap Excel atau ekspor SPJ terpilih untuk laporan aset. |
| [Dukung Kami](#dukung-kami) | Membuka informasi dukungan melalui Saweria. |
| [Pembaruan Aplikasi](#pembaruan-aplikasi) | Memeriksa dan memasang pembaruan aplikasi. |

#### Petunjuk per menu

##### Identitas Satuan Pendidikan

Menu ini mengatur kop surat dan penanda tangan yang dicetak pada dokumen. Identitas disimpan sebagai beberapa periode, sehingga perubahan nama atau pejabat dapat dicatat tanpa mengubah periode sebelumnya.

1. Pilih **Tambah Identitas**.
2. Isi tanggal awal berlaku. Tanggal akhir boleh dikosongkan jika periode masih berlaku.
3. Pilih status **Aktif** agar identitas digunakan pada dokumen, atau **Nonaktif** untuk menyimpan periode sebagai arsip.
4. Isi nama pemerintah daerah/yayasan, nama dan alamat satuan pendidikan, tempat surat, serta data kepala satuan pendidikan, bendahara, dan pengurus barang.
5. Tambahkan logo pemerintah daerah/yayasan dan logo satuan pendidikan bila diperlukan. Periksa pratinjau kop surat.
6. Tekan **Simpan Identitas**. Gunakan tanggal pratinjau di bagian atas untuk memeriksa identitas yang berlaku pada tanggal tertentu.
7. Pada daftar periode, gunakan **Edit** untuk memperbaiki entri, **Duplikat** untuk membuat periode baru berdasarkan entri lama, atau **Hapus** untuk menghapus entri yang tidak diperlukan.

Gunakan **Ubah Lokasi Database ARKAS** di menu ini untuk memilih atau mengganti file database ARKAS yang akan dibaca aplikasi. Lokasi juga dapat dipilih ketika memulai sinkronisasi.

##### Referensi Kegiatan

Tekan **Sinkron ARKAS**, pilih tahun dan sumber dana jika aplikasi meminta cakupan, lalu tunggu proses selesai. Sinkronisasi menambah atau memperbarui data kegiatan; referensi lokal yang tidak terdapat di ARKAS tidak dihapus. Kegiatan dari anggaran draft juga dapat disertakan. Gunakan pencarian dan filter untuk menampilkan kegiatan tertentu. **Ekspor Excel** mengunduh daftar yang sedang ditampilkan. Tombol **Hapus** menghapus satu referensi yang dipilih.

##### Referensi Barang

Tekan **Sinkron ARKAS**, pilih tahun dan sumber dana, lalu gunakan pencarian dan filter untuk melihat referensi yang tersimpan. Tabel menampilkan kode rekening, ID barang, nama, satuan, dan rentang harga referensi. Tombol salin di samping kode rekening atau ID barang menyalin nilainya. Daftar panjang memakai halaman; gunakan **Sebelumnya** dan **Berikutnya** untuk berpindah. **Ekspor Excel** mengunduh data sesuai pencarian dan filter. Tombol **Buka Draft RKAS** berpindah ke menu penyusunan draft.

##### Rekening Belanja

Menu ini mengimpor daftar rekening dari file Excel, menampilkan data yang tersimpan, dan menyediakan aksi untuk menghapus rekening. File harus memiliki lembar pertama berisi kolom:

| Kolom | Keterangan |
| --- | --- |
| `kode_rekening_belanja` | Kode rekening; wajib diisi. |
| `nama_rekening_belanja` | Nama rekening; wajib diisi. |
| `rekap_rekening_belanja` | Nama/kategori rekap yang akan dipakai untuk pengelompokan. |
| `nilai_kapitalisasi_belanja` | Nilai kapitalisasi; diisi angka, atau `0` jika tidak digunakan. |

Pilih file `.xlsx` atau `.xls`, lalu tekan **Import Rekening**. Baris tanpa kode atau nama rekening tidak diimpor. Periksa hasil impor pada daftar rekening tersimpan.

##### Draft RKAS

Menu ini digunakan untuk menyusun rencana belanja pada konteks tahun, sumber dana, dan anggaran yang dipilih. Data RKAS harus sudah tersedia di aplikasi agar konteks dan pagu dapat dipakai.

1. Pilih konteks dari daftar **Tahun / sumber dana / anggaran**.
2. Gunakan daftar baris untuk menambah atau mengubah kegiatan, rekening/barang, satuan, harga satuan, dan volume bulanan. Pilih referensi kegiatan dan barang yang sesuai bila tersedia.
3. Tinjau ringkasan **Pagu RKAS**, **Jumlah**, nilai **Tahap 1** dan **Tahap 2**, serta **Sisa Pagu**. Periksa peringatan selisih pagu atau realisasi yang ditampilkan aplikasi.
4. Tekan **Simpan Draft** setelah perubahan selesai. Shortcut `Ctrl+S` juga tersedia.
5. Gunakan **Rekap BOSP** untuk melihat jumlah rencana per komponen. Pilih status sekolah **Negeri** atau **Swasta** untuk memuat ketentuan yang sesuai. Jika perlu, tekan **Edit Ketentuan** untuk mengatur batas minimal/maksimal persentase pagu, menambah komponen, lalu simpan ketentuan.

Pada tabel Draft RKAS, menu kolom menyediakan pengurutan, filter nilai, menyembunyikan atau menampilkan kolom, dan membekukan kolom. Lebar kolom dapat diubah dengan menyeret batasnya. Baris yang berasal dari realisasi BKU ditandai dan tidak dapat diduplikat atau dihapus dari draft.

Draft RKAS merupakan perencanaan di aplikasi dan bukan pengganti pengesahan atau penginputan pada sistem resmi.

##### RKAS

Tekan **Sinkron ARKAS** untuk membaca anggaran dan rincian RKAS dari database yang dipilih. Pada daftar, pilih revisi anggaran lalu tekan **Tampilkan**. Rincian dapat dilihat dalam empat tampilan: **Tahunan**, **Tahapan**, **Bulanan**, dan **Rekap Barang/Jasa & Modal**. Pilih tahap atau bulan untuk membatasi rincian. Data RKAS tersimpan di aplikasi sebagai salinan untuk ditinjau.

##### Upload BKU

Menu ini sementara dinonaktifkan dari navigasi. Jangan gunakan alur unggah PDF dari menu ini. Untuk memasukkan transaksi yang didukung saat ini, gunakan **Data BKU → Sinkron ARKAS**.

##### Data BKU

Menu ini menampilkan transaksi BKU tersimpan. Gunakan filter tahun/sumber dana/anggaran, tahap, bulan, atau pencarian untuk menemukan transaksi. Tahap 1 mencakup Januari–Juni dan Tahap 2 mencakup Juli–Desember. **Segarkan Data** memuat ulang daftar. Pilih satu atau beberapa baris untuk menggunakan **Hapus Terpilih**.

Untuk mengambil data terbaru, tekan **Sinkron ARKAS**, pilih konteks transaksi, lalu tentukan cara penanganan data:

- **Tambah baru, pertahankan data lama**: mempertahankan transaksi yang sudah ada; NTPN yang masih kosong dapat dilengkapi dari ARKAS.
- **Perbarui data**: memperbarui item yang waktu pembaruannya di ARKAS lebih baru.
- **Reset semua data**: mengganti data BKU dan SPJ pada konteks yang dipilih dengan data ARKAS. Aplikasi meminta konfirmasi sebelum melanjutkan.

Semua pilihan dibatasi pada konteks tahun, sumber dana, dan anggaran yang dipilih. Konteks lain tetap dipertahankan. Proses ini juga menyinkronkan data pajak terkait serta memperbarui atau membuat SPJ yang terhubung. Tombol **Tambah Manual** saat ini dinonaktifkan. Untuk menghapus satu transaksi, gunakan **Hapus** pada barisnya; pilih kotak pada beberapa baris untuk menghapus sekaligus.

##### Daftar SPJ

Daftar SPJ menampilkan draft yang berhubungan dengan transaksi, dengan filter tahun/sumber dana/anggaran, tahap, dan bulan. Tombol **Lengkapi** membuka rincian yang masih perlu diisi; setelah data lengkap, tombol berubah menjadi **Edit**. Lengkapi data toko/penerima, tanggal nota, uraian, serta kolom dokumen atau lampiran yang ditampilkan sesuai jenis belanja. Tambahkan foto bukti yang diminta untuk transaksi tersebut.

- Gunakan **Preview** untuk memeriksa dokumen yang akan diunduh atau dicetak.
- Gunakan **Unduh** pada baris yang sudah memiliki nomor kuitansi untuk mengunduh PDF SPJ.
- Gunakan **Cetak SPJ** untuk memilih dan mencetak dokumen bernomor dari daftar yang tampil. Pada preview, gunakan kontrol sebelumnya/berikutnya atau daftar pilihan untuk berpindah dokumen. Pengaturan printer dan kertas tersedia melalui **Atur Printer & Kertas**. Ukuran kertas yang tersedia adalah F4, A4, Legal, dan Letter; ukuran awalnya F4.
- **Ekspor Excel** mengunduh daftar draft sesuai filter yang dipilih.

Tombol **Generate SPJ** di daftar saat ini dinonaktifkan. SPJ terkait dapat dibuat atau diperbarui saat data BKU disinkronkan dari ARKAS. Periksa nomor kuitansi dan kelengkapan dokumen sebelum mencetak; dokumen yang dihasilkan tetap perlu ditinjau sesuai ketentuan instansi.

Di formulir **Lengkapi/Edit**, pilih jenis belanja agar aplikasi menampilkan isian dokumen yang sesuai. Rincian barang/jasa memuat volume, satuan, harga satuan, dan jumlah. Jika volume dikali harga satuan tidak sama dengan nilai transaksi, periksa tanda peringatan sebelum menyimpan. Foto bukti dapat diunggah, ditempel dari clipboard dengan `Ctrl+V`, atau dibuat dengan AI. Batas formulir adalah 15 foto.

Jenis belanja menentukan kolom dokumen dan foto yang diminta. Form yang muncul dapat berbeda untuk setiap transaksi:

| Jenis belanja | Dokumen/lampiran yang disediakan aplikasi |
| --- | --- |
| Honor atau jasa | Tanda terima pembayaran, surat tugas, daftar hadir, dan foto kegiatan. |
| Makanan dan minuman | Nota pembelian, daftar hadir, serta foto barang atau kegiatan. |
| Perjalanan dinas | Tanda terima, surat tugas, SPPD, notula kegiatan, foto kegiatan, dan nota pembelian opsional. |
| Sewa | Tanda terima serta foto KTP, kegiatan, kendaraan/STNK sesuai kebutuhan. |
| Jasa tukang | Tanda terima, daftar hadir, RAB, dan foto KTP serta kondisi sebelum, proses, dan sesudah. |
| Fotokopi | BAST, nota pembelian, dan tautan file master melalui QR. |
| Telepon, listrik, air, SIPLah | Tidak ada lampiran tambahan yang dikonfigurasi pada formulir jenis belanja ini. |
| Biaya registrasi | Foto kegiatan. |
| Pembelanjaan umum | BAST, nota pembelian, dan foto barang. |
| Bahan bangunan | BAST, RAB, nota pembelian, dan foto barang. |

##### Rekap Pajak

Menu ini menampilkan data pajak hasil sinkronisasi. Filter tersedia untuk tahun/sumber dana/anggaran, tahap, dan bulan. Tahap 1 mencakup Januari–Juni dan Tahap 2 mencakup Juli–Desember. Tabel merangkum uraian, nomor bukti, jenis dan persentase pajak, nominal pajak, nominal yang wajib disetor, NTPN, serta konteks.

Tekan **Sinkron ARKAS** untuk membaca transaksi dan pajak dari konteks yang dipilih. Jika NTPN belum ada di aplikasi, sinkronisasi dapat melengkapinya. Sinkronisasi ini juga memperbarui data BKU dan SPJ terkait, bukan hanya tabel pajak.

##### Rekap Belanja

1. Pilih tahun/sumber dana dan tahap, lalu tekan **Generate Data**.
2. Aktifkan **Detail** bila perlu memeriksa rincian transaksi, nomor bukti, rekening, harga satuan, dan jumlah.
3. Salin **Kode Template** pada kelompok rekap yang diperlukan ke sel/rumus pada template Excel yang sesuai.
4. Unggah file `.xlsx`, lalu tekan **Download Rekap** untuk menghasilkan workbook dengan nilai rekap.

Menu ini juga menyediakan pilihan uraian rekap dan **Ekspor ke Laporan Aset** untuk SPJ yang dipilih. Centang kelompok uraian yang diperlukan setelah generate, lalu ekspor. Jika filter berubah, generate ulang data sebelum mengekspor. `contoh_template_rekap_belanja.xlsx` adalah contoh format, bukan jaminan bahwa semua format template daerah akan langsung cocok. Sesuaikan kode template dengan struktur workbook yang digunakan.

##### Dukung Kami

Menu ini memuat tautan dan QR Saweria untuk pengguna yang ingin mendukung pengembangan aplikasi. Penggunaan menu ini tidak diperlukan untuk menjalankan fitur pencatatan.

##### Pembaruan Aplikasi

Tekan **Cek Pembaruan** saat perangkat terhubung ke internet. Jika pembaruan tersedia, ikuti status unduhan sampai tombol **Mulai Ulang & Terapkan Update** dapat digunakan. Jangan tutup aplikasi saat pembaruan masih diunduh atau dipasang.

### Gambar dengan AI

Untuk membuat gambar pendukung, buka **Lengkapi/Edit** pada Daftar SPJ lalu tekan ikon bot pada baris rincian barang. Pada penggunaan pertama, pilih penyedia melalui ikon roda gigi, isi API key bila diminta, lalu simpan pengaturan. Gambar yang dihasilkan masuk ke lampiran foto transaksi.

- Pilihan penyedia mencakup Pollinations, Hugging Face Inference Providers, Google Gemini, OpenAI Images, dan endpoint HTTPS khusus yang kompatibel dengan OpenAI Images API. Model dan endpoint dapat berbeda menurut penyedia.
- Setiap penyedia dapat memiliki persyaratan akun, API key/token, kuota, dan biaya sendiri. Periksa ketentuan penyedia sebelum menggunakannya.
- Pollinations memerlukan secret key berawalan `sk_`; App Key berawalan `pk_` tidak dapat langsung digunakan sebagai secret key.
- Hugging Face memerlukan token dengan izin Inference Providers dan dapat memerlukan kredit/billing. Gemini memerlukan API key Google AI Studio.
- OpenAI Images memerlukan API key dan billing API; langganan ChatGPT tidak termasuk saldo API.
- Pengaturan penyedia dan API key dapat diubah melalui tombol roda gigi.
- API key disimpan menggunakan fasilitas penyimpanan aman sistem operasi pada komputer yang digunakan. Permintaan pembuatan gambar dikirim ke penyedia layanan yang dipilih.

### Catatan sinkronisasi dan data

- Database ARKAS adalah sumber data yang dibaca saat sinkronisasi. Aplikasi menyimpan data yang dipilih ke database aplikasi dan tidak mengubah database ARKAS.
- Periksa tahun, sumber dana, dan anggaran sebelum sinkronisasi. Pilihan **Reset semua data** mengganti BKU dan SPJ pada konteks tersebut; ekspor atau simpan salinan data penting sebelum menjalankannya.
- Data lama yang tidak memiliki informasi tahun/sumber dana/anggaran dapat tampil pada pilihan **Belum ditentukan** jika pilihan tersebut tersedia.
- Database aplikasi dan lampiran lokal pada versi desktop dienkripsi saat tersimpan. Kunci dilindungi penyimpanan aman sistem operasi dan terikat pada profil pengguna Windows; menyalin file database saja ke komputer atau akun lain tidak cukup untuk membukanya.
- Data hasil sinkronisasi dan dokumen tetap perlu diperiksa terhadap bukti sumber serta aturan pelaporan yang berlaku. Aplikasi bukan pengganti ARKAS atau sistem pelaporan resmi.

## Panduan Pengembang

### Teknologi

- **Aplikasi desktop:** Electron
- **Antarmuka:** HTML, CSS, JavaScript, dan Vite
- **Backend:** Python, FastAPI, dan SQLAlchemy
- **Database:** SQLite
- **Dokumen PDF:** pdfmake di sisi frontend

### Persyaratan

- Node.js dan npm
- Python yang dapat dijalankan dengan perintah `python`, beserta pip
- Python 3.10 64-bit untuk proses build installer sesuai skrip proyek

### Menyiapkan lingkungan pengembangan

Dari direktori utama repository, buat dan aktifkan virtual environment Python, pasang dependensi, lalu pasang dependensi Node.js untuk root dan frontend:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt
npm install
npm install --prefix frontend
```

Jalankan aplikasi dalam mode pengembangan:

```powershell
npm start
```

Perintah tersebut menjalankan Vite dan Electron. Electron menjalankan backend Python sebagai proses anak; backend memilih port lokal secara dinamis. Karena itu, backend tidak menggunakan port tetap `8000`.

### Melihat struktur database ARKAS

Gunakan skrip berikut untuk mengekspor tabel, kolom, indeks, foreign key, view, trigger, dan SQL pembentuk objek database ke file teks:

```powershell
node frontend\lihat-struktur-arkas.cjs "C:\path\ke\database-arkas.db"
```

Secara default, hasil disimpan di folder database dengan nama `<nama-database>-struktur.txt` (contoh: `database-arkas-struktur.txt`). Lokasi/nama keluaran dapat diberikan sebagai argumen kedua; gunakan ekstensi `.txt`. Skrip membaca database dalam mode read-only dan mendukung SQLite maupun SQLCipher. Untuk database dengan kunci khusus, atur variabel lingkungan `ARKAS_DB_KEY` sebelum menjalankan skrip.

### Build aplikasi

Pada Windows, setelah persyaratan dan dependensi di atas tersedia, jalankan dari direktori utama:

```powershell
npm run build
```

Skrip build menjalankan PyInstaller untuk backend Python 3.10 64-bit, build frontend, lalu membuat paket Electron. Konfigurasi dan lokasi output ditentukan oleh skrip serta konfigurasi proyek.

Sertifikat code-signing tidak diwajibkan untuk build maupun update Windows. Installer dan update tanpa tanda tangan dapat digunakan, tetapi Windows mungkin menampilkan peringatan penerbit tidak dikenal dan aplikasi tidak memverifikasi tanda tangan publisher pada update. Unduh rilis hanya dari sumber resmi proyek dan jangan jalankan installer yang sumbernya tidak dapat diverifikasi.

File `.env` pengembangan tidak disertakan dalam paket backend. Saat aplikasi Electron pertama kali berjalan, kunci database dibuat dan disimpan menggunakan penyimpanan aman sistem operasi. Pada pembaruan, data SQLite lama, backup migrasi, serta file lampiran lama dipindahkan secara otomatis tanpa mengubah isi datanya; aplikasi membuat backup database terenkripsi sebelum mengganti database utama. Proses enkripsi database besar dapat memerlukan beberapa menit, jadi biarkan aplikasi tetap terbuka dan jangan hentikan proses backend. Jangan hapus file backup migrasi secara manual sebelum aplikasi berhasil dibuka.

### Tes

Tes frontend (PDF dan pembaca ARKAS) dapat dijalankan dari folder `frontend`:

```powershell
Set-Location frontend
node --test tests\spjPdf.font.test.mjs tests\arkasReader.rkas.test.mjs tests\arkasReader.tax.test.mjs
```

Tes backend menggunakan `pytest` dan dependensi backend:

```powershell
python -m pytest backend\tests -q
```

Jika `pytest` belum tersedia di lingkungan pengembangan, pasang terlebih dahulu menggunakan pip.

### Struktur proyek

```text
backend/
  main.py             API FastAPI dan alur bisnis backend
  database.py         Koneksi dan sesi database
  models.py           Model tabel SQLAlchemy
  alembic/            Migrasi skema database
  tests/              Tes backend
frontend/
  index.js            Proses utama Electron
  preload.js          Jembatan API aman antara Electron dan antarmuka
  arkasReader.cjs     Pembaca database ARKAS untuk proses utama Electron
  lihat-struktur-arkas.cjs  Utilitas untuk melihat skema database ARKAS
  Index.html          Dokumen HTML aplikasi
  src/
    app.js            Antarmuka dan alur aplikasi
    ui.js             Komponen antarmuka bersama
    styles.css        Gaya aplikasi
    spjConfig.js      Konfigurasi jenis belanja dan lampiran
    pdf/spjPdf.js     Pembuatan dokumen PDF SPJ
  tests/              Tes frontend
```

Untuk detail paket, skrip, dan konfigurasi build, lihat `package.json` di direktori utama dan `frontend/package.json`.

## Lisensi

Berikut adalah lisensi penggunaan perangkat lunak ini:

### LICENSE — APLIKASI SPJ BOSP

**Bahasa Indonesia (BAHASA INDONESIA):**

**Hak Cipta © 2026 Muh. Rofiq**

**Izin Penggunaan:**
Pemilik (Muh. Rofiq) memberikan izin non-eksklusif dan tanpa biaya untuk menggunakan (hanya biaya donasi pengembangan aplikasi), menyalin, memodifikasi, dan mendistribusikan perangkat lunak ini untuk keperluan internal sekolah atau instansi pemerintahan. Perjanjian lisensi terpisah diperlukan untuk penggunaan komersial, redistribusi tertutup, atau integrasi pihak ketiga yang menghasilkan pendapatan — silakan hubungi pemilik proyek.

**Ketentuan Umum:**
- **Atribusi:** Sertakan file `license.txt` ini atau catatan atribusi setara pada distribusi sumber atau dokumentasi.
- **Larangan:** Dilarang menghapus atau mengaburkan pemberitahuan hak cipta.
- **Penafian:** Perangkat lunak disediakan "SEBAGAIMANA ADANYA" tanpa jaminan tersurat atau tersirat. Pemilik tidak bertanggung jawab atas kerusakan atau kehilangan data yang timbul dari penggunaan perangkat lunak ini.

**Ringkasan Proyek — Fitur Utama:**
- Impor data referensi kegiatan dan rekening belanja.
- Input manual data pembelanjaan dari dana BOSP.
- Ekstrak BKU menjadi dokumen SPJ BOSP.
- Rekapitulasi Belanja Pertahap dan Per Tahun

**Lisensi Alternatif:**
Jika Anda memerlukan lisensi standar (mis. MIT, Apache 2.0) atau perjanjian tertulis, silakan hubungi pemilik proyek untuk pembahasan dan penyesuaian lisensi.

### LICENSE — SPJ BOSP APPLICATION

**English (ENGLISH):**

**Copyright © 2026 Muh. Rofiq**

**Permission of Use:**
The owner (Muh. Rofiq) grants a non-exclusive and royalty-free license to use (development support may be provided via voluntary donations), copy, modify, and distribute this software for internal use by schools or government institutions.
A separate license agreement is required for commercial use, closed redistribution, or third-party integration that generates revenue — please contact the project owner.

**General Terms:**
- **Attribution:** Include this `license.txt` file or an equivalent attribution notice in any source distribution or documentation.
- **Restriction:** Removal or obscuring of copyright notices is strictly prohibited.
- **Disclaimer:** This software is provided "AS IS", without any express or implied warranties. The owner shall not be liable for any damages or data loss arising from the use of this software.

**Project Summary — Main Features:**
- Import reference data for activities and expenditure accounts.
- Manual input of expenditure data from BOSP funds.
- Extract BKU data into SPJ BOSP documents.
- Expenditure recap by phase and by fiscal year.

**Alternative Licensing:**
If you require a standard open-source license (e.g., MIT, Apache 2.0) or a formal written agreement, please contact the project owner to discuss licensing options and customization.

---

[![Total Downloads](https://img.shields.io/github/downloads/rofiq2774/Aplikasi-SPJ-BOSP-v2/total?style=for-the-badge&label=Pengguna%20&color=2ea44f)](https://github.com/rofiq2774/Aplikasi-SPJ-BOSP-v2/releases)
