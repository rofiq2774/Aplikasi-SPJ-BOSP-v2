# Log Pekerjaan AI Agent

Catatan bersifat append-only. Waktu menggunakan zona lokal `Asia/Jakarta` (UTC+07:00).

## 2026-12-10 05:40:28 +07:00

- **Jenis pekerjaan:** Dokumentasi / konfigurasi instruksi AI agent.
- **Skill relevan:** Tidak ada skill khusus yang relevan untuk menambahkan panduan repositori dan format log.
- **File terdampak:**
  - `AGENTS.md:1-23` — menambahkan kewajiban memilih dan membaca skill relevan sebelum bekerja, batas penggunaan instruksi skill, serta aturan pencatatan hasil pekerjaan.
  - `.github/copilot-instructions.md:70-72` — mengarahkan Copilot ke panduan repositori dan log pekerjaan.
  - `logs/agent-work-log.md:1-14` — membuat format log append-only dan mencatat pekerjaan ini.
- **Validasi:** `git diff --check` berhasil; nomor baris file diverifikasi.
- **Status:** BERHASIL.

## 2026-12-10 06:15:00 +07:00

- **Jenis pekerjaan:** Penyeragaman dan penyempurnaan UI seluruh aplikasi.
- **Skill relevan:** `antislop-ui/SKILL.md`, `antislop/SKILL.md` dengan mode DURING (session override).
- **File terdampak:**
  - `frontend/src/styles.css:3994-4337` — menambahkan kontrak visual terpadu untuk shell aplikasi, sidebar, topbar, kartu, form, tabel, badge, dialog, toast, responsivitas, dan area unggah BKU.
  - `frontend/src/app.js:10747-10748` — mengganti gaya inline tab unggah BKU dengan kelas kelas UI terpadu `tab-bku-upload` dan `bku-upload-card`.
- **Validasi:** `git diff --check` berhasil; build backend PyInstaller berhasil; build React/Vite berhasil; pengepakan Electron/NSIS berhasil dan menghasilkan installer. Peringatan build: ukuran bundle React melampaui 500 kB dan konfigurasi paket melaporkan metadata `description`/`author` yang belum tersedia.
- **Status:** BERHASIL.

## 2026-12-10 05:59:18 +07:00

- **Jenis pekerjaan:** Dokumentasi / efisiensi penggunaan konteks AI agent.
- **Skill relevan:** Tidak ada skill khusus yang relevan; folder skill diperiksa dan tidak ditemukan panduan efisiensi token yang sesuai.
- **File terdampak:**
  - `AGENTS.md:13-21` — menambahkan panduan pencarian dan pembacaan terarah, pembatasan keluaran, penggunaan ulang hasil, validasi minimum, delegasi secukupnya, dan respons ringkas.
  - `logs/agent-work-log.md:26-33` — mencatat perubahan dan hasil validasi tugas ini.
- **Validasi:** `git diff --check` dan pemeriksaan nomor baris setelah perubahan.
- **Status:** BERHASIL.
