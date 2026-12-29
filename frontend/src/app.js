import * as XLSX from "xlsx";
import UI from "./ui.js";
import { iconSvg } from "./icons.js";
import { buildSpjPdf, setBackendOriginGetter } from "./pdf/spjPdf.js";
import {
  getFotoJenisLabel,
  getTandaTerimaTaxField,
  JENIS_BELANJA_SPJ,
} from "./spjConfig.js";
import { parseTanggalToDate } from "./dateUtils.mjs";
import {
  calculateRkasPaguBalance,
  calculateRkasStagePercent,
} from "./rkasSavings.mjs";
import {
  applyBkuRealizationsToRkasItems,
  calculateRkasDraftLineAmount,
  calculateRkasDraftMonthAmount,
  enrichBkuActivityNames,
} from "./rkasRealization.mjs";
import {
  groupRkasContexts,
  latestActiveRkasContexts,
} from "./rkasContexts.mjs";
import {
  appendMissingDraftRkasBaseItems,
  buildDraftRkasExcelRows,
  draftRkasArkasName,
  draftRkasBarangScopePriority as getDraftRkasBarangScopePriority,
  draftRkasDuplicateMatches,
  draftRkasSourceIdentity,
  draftRkasIdentityForMatching,
  draftRkasSyncIdentityMatches,
  draftRkasSearchText,
  filterActiveDraftRkasItems,
  filterDraftRkasReferencesForContext,
  findDraftRkasReferenceForBaseItem as findDraftRkasMasterReference,
  draftRkasSourceItemKey,
  hasDraftRkasDuplicate,
  hasDraftRkasPriceChange,
  replaceDraftRkasReferenceScope,
  reconcileDeletedDraftRkasItemsAfterSync,
  sortDraftRkasBarangReferences,
} from "./rkasDraftItems.mjs";
import {
  draftRkasFilterKey,
  filterDraftRkasItems,
  getDraftRkasSearchPriority,
  getDraftRkasColumnValue,
  getDraftRkasMenuPosition,
  matchesDraftRkasSearch,
  sortDraftRkasItems,
} from "./rkasTable.mjs";
import { renderAsyncStateMarkup } from "./asyncState.mjs";

// ===================== BACKEND BASE URL (child_process) =====================
// Backend TIDAK lagi dilayani oleh "servis localhost" statis (port 8000).
// FastAPI HANYA berjalan sebagai child_process yang di-spawn Electron pada
// port dinamis; base URL dikirim ke renderer lewat IPC
// (window.electronAPI.getBackendUrl()). Tidak ada fallback hardcode — kalau
// origin belum tersedia, request ditolak dengan error yang jelas (dan dicatat
// ke app.log), bukan menembak port mati.
let _backendOrigin = ""; // contoh: "http://127.0.0.1:54321" (port dinamis child_process)
let _backendToken = "";
let _kwitansiList = [];
const SPJ_PRINT_SETTINGS_KEY = "spj-print-settings";
const SPJ_PAPER_SIZES = {
  f4: { label: "F4 (215 × 330 mm)", width: 215, height: 330 },
  a4: { label: "A4 (210 × 297 mm)", width: 210, height: 297 },
  legal: { label: "Legal (216 × 356 mm)", width: 216, height: 356 },
  letter: { label: "Letter (216 × 279 mm)", width: 216, height: 279 },
};
setBackendOriginGetter(() => _backendOrigin);
const API_BASE = new Proxy(
  {},
  {
    get: (_t, prop) => {
      if (prop === "toString" || prop === Symbol.toPrimitive) {
        return () => `${_backendOrigin}/api`;
      }
      return `${_backendOrigin}/api`;
    },
  },
);

// Janji (promise) global agar semua pemanggil cukup melakukan
// `await ensureBackendReady()` dan selalu mendapat origin yang benar
// (tidak ada race condition dengan DOMContentLoaded). Retry sampai
// child_process melapor siap via IPC.
let _backendInitPromise = null;

// Verifikasi akhir: origin dari IPC saja TIDAK cukup. Electron menunggu
// /health sebelum membuka jendela, tetapi pada beberapa kondisi (mis. DB lama
// yang skemanya sedang diselaraskan ulang) backend bisa menolak request API
// pertama dengan HTTP 500. Karena itu renderer WAJIB memeriksa sendiri
// GET /health dan baru menganggap backend siap setelah menjawab 200 —
// mencegah permintaan (fetch) dikirim "terlalu cepat" saat backend belum siap.
async function waitForBackendHealth(origin, maxTries = 60) {
  for (let i = 0; i < maxTries; i++) {
    try {
      const res = await fetch(`${origin}/health`, { cache: "no-store" });
      if (res.ok) {
        appLog("info", `Backend /health siap (percobaan ${i + 1}).`);
        return true;
      }
      // 503 = backend hidup tetapi masih menyiapkan skema DB — terus menunggu.
      appLog(
        "warn",
        `Backend /health belum siap (HTTP ${res.status}) — menunggu...`,
      );
    } catch (e) {
      appLog(
        "warn",
        `Backend /health belum dapat dijangkau: ${e.message || e}`,
      );
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  appLog(
    "error",
    "Backend /health tidak kunjung siap setelah ~30 detik — permintaan API mungkin gagal.",
  );
  return false;
}

async function deleteMasterKegiatanArkas(id) {
  if (
    !(await UI.confirm(
      "Hapus referensi kegiatan pada tahun dan sumber dana ini?",
      {
        title: "Hapus Referensi ARKAS",
        okText: "Hapus",
        danger: true,
      },
    ))
  )
    return;
  try {
    const response = await apiFetch(
      `${API_BASE}/master-kegiatan/arkas/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.detail || "Gagal menghapus referensi ARKAS.");
    await loadMasterKegiatan();
    await loadFiscalContexts();
    showToast("Berhasil!", result.message || "Referensi ARKAS dihapus.");
  } catch (error) {
    showToast("Gagal!", error.message || "Gagal menghapus referensi ARKAS.");
  }
}

function ensureBackendReady() {
  if (_backendOrigin) return Promise.resolve(_backendOrigin);
  if (!_backendInitPromise) {
    _backendInitPromise = (async () => {
      const maxTries = 60; // ~30 detik (retry tiap 500 ms)
      for (let i = 0; i < maxTries; i++) {
        try {
          if (
            window.electronAPI &&
            typeof window.electronAPI.getBackendUrl === "function"
          ) {
            const [url, token] = await Promise.all([
              window.electronAPI.getBackendUrl(),
              window.electronAPI.getBackendToken(),
            ]);
            if (url && token) {
              // Jangan langsung mengembalikan origin — tunggu /health menjawab
              // 200 lebih dulu agar tidak ada fetch yang mendahului kesiapan
              // backend (penyebab "FETCH <- 500 GET /api/identitas-periode").
              const ready = await waitForBackendHealth(url, 40); // ~20 detik
              _backendOrigin = url;
              _backendToken = token;
              appLog(
                "info",
                `Backend child_process aktif di ${_backendOrigin}` +
                  (ready
                    ? ""
                    : " (health check belum lolos — akan dicoba ulang)"),
              );
              if (!ready) {
                // Izinkan percobaan health ulang di kemudian hari.
                _backendReadyChecked = false;
              } else {
                _backendReadyChecked = true;
              }
              return _backendOrigin;
            }
          } else {
            appLog(
              "error",
              "electronAPI.getBackendUrl tidak tersedia — preload gagal dimuat?",
            );
            break;
          }
        } catch (e) {
          appLog(
            "error",
            `Gagal mengambil URL backend dari main process: ${e.message || e}`,
          );
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      _backendInitPromise = null; // izinkan percobaan ulang di kemudian hari
      appLog(
        "error",
        "Base URL backend kosong — child_process belum siap. Servis localhost statis sudah dinonaktifkan, tidak ada fallback.",
      );
      return "";
    })();
  }
  return _backendInitPromise;
}

// Penanda apakah health check terakhir lolos; dipakai apiFetch untuk mencoba
// ulang secara ringan bila backend sempat dilaporkan belum siap.
let _backendReadyChecked = false;

// Nama lama tetap dipertahankan (alias) demi kompatibilitas.
async function initBackendBaseUrl() {
  return ensureBackendReady();
}

function getServerRoot() {
  return _backendOrigin;
}

// ===================== LOG KEJADIAN FRONTEND -> app.log (WAJIB) =====================
// Semua kejadian frontend dicatat ke app.log yang sama dengan log backend
// (ditulis oleh main process Electron via IPC "renderer-log").
function appLog(level, message) {
  const msg = String(message ?? "");
  try {
    if (window.electronAPI && typeof window.electronAPI.logApp === "function") {
      window.electronAPI.logApp(level, msg);
    }
  } catch (e) {
    /* logging tidak boleh memecah aplikasi */
  }
  // Pantulan ke konsol dev untuk kemudahan debugging
  try {
    if (level === "error") console.error(msg);
    else if (level === "warn") console.warn(msg);
    else console.log(msg);
  } catch (e) {}
}

// Hook pembungkus fetch: catat SETIAP request API (mulai, status, error) ke app.log.
async function apiFetch(url, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  // BUG v1.2.4 (akar masalah "FETCH <- 500 GET /api/identitas-periode"):
  // tunggu origin child_process SIAP lebih dulu, BARU URL dibentuk.
  // Selama ini beberapa pemanggil (mis. loadIdentitasPeriode) menyusun URL
  // dari Proxy API_BASE SEBELUM _backendOrigin terisi. Saat origin masih
  // kosong, `${API_BASE}/...` menghasilkan string RELATIF "/api/..." yang
  // meski kemudian dijahit ke origin oleh blok di bawah, pada build lama
  // sempat tertangkap proxy Vite (port 5173 -> port statis 8000 yang sudah
  // dimatikan) dan menjawab 500 sebelum retry sempat menolong.
  await ensureBackendReady();
  if (!_backendOrigin) {
    appLog(
      "error",
      `FETCH DITOLAK (backend child_process belum siap): ${method} ${url}`,
    );
    throw new Error(
      "Backend child_process belum siap. Tidak ada servis localhost statis sebagai fallback.",
    );
  }
  // BUG v1.2.4 (lanjutan): sebagian pemanggil masih menulis url relatif seperti
  // "/api/identitas-periode". Di mode dev, fetch relatif mengenai origin Vite
  // (http://localhost:5173) — BUKAN backend child_process di port dinamis —
  // sehingga muncul "FETCH <- 500 GET /api/identitas-periode" dari log renderer.
  // Karena itu setiap URL yang belum absolut selalu digabung dulu ke origin
  // backend yang sebenarnya. Penjahitan ini kini berjalan SETELAH
  // ensureBackendReady() di atas, sehingga _backendOrigin dijamin terisi dan
  // URL relatif hasil pembentukan dini tetap diarahkan ke child_process,
  // bukan ke proxy Vite.
  let finalUrl = url;
  try {
    if (typeof url === "string" && !/^https?:\/\//i.test(url)) {
      const pathPart = url.startsWith("/") ? url : `/${url}`;
      finalUrl = `${_backendOrigin}${pathPart}`;
    }
  } catch (_) {
    finalUrl = url;
  }
  appLog("info", `FETCH -> ${method} ${finalUrl}`);
  try {
    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${_backendToken}`);
    const res = await fetch(finalUrl, { ...options, headers });
    appLog(
      res.status >= 400 ? "error" : "info",
      `FETCH <- ${res.status} ${method} ${finalUrl}`,
    );
    return res;
  } catch (e) {
    appLog("error", `FETCH GAGAL ${method} ${finalUrl}: ${e.message || e}`);
    throw e;
  }
}

// Tangkap semua error runtime & unhandled rejection di renderer agar masuk app.log
window.addEventListener("error", (e) => {
  appLog(
    "error",
    `Renderer error: ${e.message} @ ${e.filename || "?"}:${e.lineno || 0}`,
  );
});
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason;
  appLog(
    "error",
    `Unhandled rejection: ${(r && r.stack) || (r && r.message) || r}`,
  );
});
// ============================================================================

let appVersion = "-";
document.title = `Aplikasi SPJ BOSP v${appVersion}`;

// State
let bkuData = null;
let bkuCurrentViewData = [];
const selectedBkuRows = new Map();
let pengaturan = {
  nama_sekolah: "",
  nama_kepala_sekolah: "",
  nip_kepala_sekolah: "",
  nama_bendahara: "",
  nip_bendahara: "",
  nama_pengurus_barang: "",
  nip_pengurus_barang: "",
  alamat_sekolah: "",
};
let masterKegiatan = [];
let masterKegiatanVisible = [];
let masterBarangArkas = [];
let masterBarangArkasVisible = [];
let masterBarangArkasLoaded = false;
let masterBarangArkasLatestLoaded = false;
let masterBarangArkasScopes = [];
const masterBarangArkasLoadedScopes = new Set();
let masterBarangArkasPage = 0;
const MASTER_BARANG_PAGE_SIZE = 100;
let masterRekeningBelanja = [];
let activeTab = "identitas";
let fiscalContexts = [];
let arkasTaxRows = [];
let arkasTaxLoadRequest = 0;
let rekapDisplayedGroups = [];
let rekapSpjScopeKey = "";
let rkasContexts = [];
let rkasItems = [];
let rkasSelectedContext = null;
let rkasReportView = "tahunan";
let rkasSelectedMonth = "all";
let rkasSelectedStage = "all";
let rkasSelectedRecapPeriod = "tahunan";
let draftRkasContext = null;
let draftRkasLoadedContextKey = "";
let draftRkasItems = [];
let draftRkasBudget = 0;
let draftRkasBaseItems = [];
let draftRkasBkuItems = [];
let draftRkasBkuHistoryWarning = "";
let draftRkasActivities = [];
let draftRkasSortedBarangCache = null;
let draftRkasBaseReferenceCache = new WeakMap();
let draftRkasActiveSuggestionInput = null;
let draftRkasDirty = false;
let draftRkasSearchQuery = "";
let draftRkasActivityPickerIndex = -1;
let draftRkasActivityPickerTrigger = null;
let draftRkasActivityPickerListenersBound = false;
let draftRkasActivityPickerActiveIndex = -1;
let draftRkasBarangPickerIndex = -1;
let draftRkasBarangPickerTrigger = null;
let draftRkasBarangPickerListenersBound = false;
let draftRkasBarangPickerActiveIndex = -1;
const DRAFT_RKAS_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];
const DRAFT_RKAS_COLUMN_WIDTHS_KEY = "draft-rkas-column-widths-v1";
const DRAFT_RKAS_FROZEN_COLUMNS_KEY = "draft-rkas-frozen-columns-v1";
const DRAFT_RKAS_HIDDEN_COLUMNS_KEY = "draft-rkas-hidden-columns-v1";
const DRAFT_RKAS_SORT_KEY = "draft-rkas-sort-v1";
const DRAFT_RKAS_FILTERS_KEY = "draft-rkas-filters-v1";
const DRAFT_RKAS_COLUMN_LABELS = [
  "Nama Kegiatan",
  "Penjelasan Kegiatan",
  "Kode Rekening",
  "Nama Barang/Jasa",
  ...DRAFT_RKAS_MONTHS.map((month) => `Volume ${month}`),
  "Satuan",
  "Harga Satuan",
  "Harga",
  "Aksi",
];
const DRAFT_RKAS_DEFAULT_COLUMN_WIDTHS = [
  245,
  240,
  130,
  230,
  ...Array(12).fill(76),
  76,
  170,
  155,
  84,
];
const DRAFT_RKAS_MIN_COLUMN_WIDTHS = [
  140,
  140,
  100,
  140,
  ...Array(12).fill(52),
  60,
  110,
  120,
  80,
];
const DRAFT_RKAS_MAX_COLUMN_WIDTHS = [
  560,
  560,
  300,
  600,
  ...Array(12).fill(150),
  160,
  320,
  320,
  180,
];

function scopeFilterValue(context) {
  return encodeURIComponent(
    JSON.stringify({
      fiscal_year: context.fiscal_year,
      source_fund_id: context.source_fund_id || "",
      budget_id: context.budget_id || "",
    }),
  );
}

function scopeFilterParams(value) {
  if (!value || value === "all") return {};
  if (value === "unspecified") {
    return {
      fiscal_year: "unspecified",
      source_fund_id: "unspecified",
      budget_id: "unspecified",
    };
  }
  const context = JSON.parse(decodeURIComponent(value));
  return {
    fiscal_year: String(context.fiscal_year),
    source_fund_id: context.source_fund_id,
    budget_id: context.budget_id,
  };
}

function scopeQueryString(value) {
  return new URLSearchParams(scopeFilterParams(value)).toString();
}

function scopeLabel(context) {
  return `${context.fiscal_year} • ${context.source_fund_name || "Nama sumber dana tidak tersedia"}`;
}

function populateFiscalScopeFilters() {
  const transactionContexts = fiscalContexts.filter((item) => item.budget_id);
  const options = [
    { value: "all", label: "Semua tahun / sumber dana / anggaran" },
    ...transactionContexts.map((context) => ({
      value: scopeFilterValue(context),
      label: scopeLabel(context),
    })),
  ];
  for (const id of ["bku-scope-filter", "spj-scope-filter"]) {
    const select = document.getElementById(id);
    if (!select) continue;
    const previous = select.value || "all";
    select.replaceChildren(
      ...options.map(({ value, label }) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        return option;
      }),
    );
    select.value = options.some((item) => item.value === previous)
      ? previous
      : "all";
  }

  const masterSelect = document.getElementById("master-scope-filter");
  if (masterSelect) {
    const masterScopes = [
      ...new Map(
        fiscalContexts.map((item) => [
          `${item.fiscal_year}:${item.source_fund_id}`,
          item,
        ]),
      ).values(),
    ];
    const masterOptions = [
      { value: "all", label: "Semua tahun / sumber dana" },
      ...masterScopes.map((context) => ({
        value: scopeFilterValue(context),
        label: `${context.fiscal_year} • ${context.source_fund_name || "Nama sumber dana tidak tersedia"}`,
      })),
    ];
    const previous = masterSelect.value || "all";
    masterSelect.replaceChildren(
      ...masterOptions.map(({ value, label }) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        return option;
      }),
    );
    masterSelect.value = masterOptions.some((item) => item.value === previous)
      ? previous
      : "all";
  }

  const rekapSelect = document.getElementById("rekap-scope-filter");
  if (rekapSelect) {
    const rekapScopes = [
      ...new Map(
        fiscalContexts.map((item) => [
          `${item.fiscal_year}:${item.source_fund_id || ""}`,
          item,
        ]),
      ).values(),
    ];
    const rekapOptions = [
      { value: "all", label: "Semua tahun / sumber dana" },
      ...rekapScopes.map((context) => ({
        value: scopeFilterValue({ ...context, budget_id: "" }),
        label: scopeLabel(context),
      })),
    ];
    const previous = rekapSelect.value || "all";
    rekapSelect.replaceChildren(
      ...rekapOptions.map(({ value, label }) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        return option;
      }),
    );
    rekapSelect.value = rekapOptions.some((item) => item.value === previous)
      ? previous
      : "all";
  }
}

function populateArkasTaxScopeFilter() {
  const select = document.getElementById("pajak-scope-filter");
  if (!select) return;

  const taxScopes = [
    ...new Map(
      fiscalContexts
        .filter((context) => context.budget_id)
        .map((context) => {
          const sourceName = String(context.source_fund_name || "").trim();
          const sourceKey = context.source_fund_id
            ? `id:${context.source_fund_id}`
            : `name:${sourceName.toLocaleLowerCase()}`;
          return [`${context.fiscal_year}:${sourceKey}`, context];
        }),
    ).values(),
  ];
  const options = [
    { value: "all", label: "Semua tahun / sumber dana / anggaran" },
    ...taxScopes.map((context) => ({
      value: scopeFilterValue({ ...context, budget_id: "" }),
      label: scopeLabel(context),
    })),
  ];
  const previous = select.value || "all";
  select.replaceChildren(
    ...options.map(({ value, label }) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      return option;
    }),
  );
  select.value = options.some((item) => item.value === previous)
    ? previous
    : "all";
}

async function loadFiscalContexts() {
  const response = await apiFetch(`${API_BASE}/fiscal-contexts`);
  const result = await response.json();
  if (!response.ok || result.status !== "success") {
    throw new Error(result.detail || "Gagal memuat konteks tahun anggaran.");
  }
  fiscalContexts = result.data || [];
  populateFiscalScopeFilters();
  populateArkasTaxScopeFilter();
}

// ---- Identitas Satuan Pendidikan per periode (menu terpadu: kop + surat + pejabat) ----
let identitasPeriodeList = []; // daftar entri dari GET /identitas-periode
let identitasAktifId = null; // entri yang tercetak untuk tanggal uji saat ini
let identitasFormMode = "new"; // "new" | "edit"
let identitasEditingId = null; // id entri yang sedang diedit

// Helper
function formatRupiah(num) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
  }).format(num);
}

// ===================== NOTIFIKASI / PERINGATAN / KONFIRMASI KUSTOM ==========
// Semua UI bersifat non-blocking, bertema native, dan TIDAK lagi memakai
// alert/confirm/prompt bawaan browser (diblokir total di ui.js).
// showMessage & showToast dipertahankan sebagai API lama namun didelegasikan
// ke implementasi kustom yang anti-bug (lihat src/ui.js).
function showMessage(type, text) {
  const map = {
    success: "success",
    error: "error",
    danger: "error",
    warning: "warning",
    info: "info",
  };
  UI.notify({
    type: map[type] || "info",
    title: "Pemberitahuan",
    message: String(text ?? ""),
    duration: 4000,
  });
}

function showToast(title, message, actionText = null, actionCallback = null) {
  // Deteksi tipe dari judul agar pemanggil lama otomatis mendapat warna tepat.
  const t = String(title || "").toLowerCase();
  let type = "info";
  if (t.includes("berhasil") || t.includes("sukses") || t.includes("success"))
    type = "success";
  else if (t.includes("gagal") || t.includes("error")) type = "error";
  else if (
    t.includes("peringatan") ||
    t.includes("warn") ||
    t.includes("hatau")
  )
    type = "warning";
  return UI.notify({
    type,
    title: String(title || "Notifikasi"),
    message: message instanceof Error ? message.message : String(message ?? ""),
    actionText,
    onAction: actionCallback,
  });
}
// ============================================================================

// Load settings
async function loadPengaturan() {
  try {
    const res = await apiFetch(`${API_BASE}/pengaturan`);
    const data = await res.json();
    if (data.data) {
      pengaturan = data.data;
      renderPengaturanForm();
    }
  } catch (err) {
    showToast("Error loading pengaturan:", err);
  }
}

//render pengaturan
function renderPengaturanForm() {
  if (!pengaturan) return;
  const fields = {
    nama_sekolah: pengaturan.nama_sekolah,
    nama_kepala: pengaturan.nama_kepala_sekolah,
    nip_kepala: pengaturan.nip_kepala_sekolah,
    nama_bendahara: pengaturan.nama_bendahara,
    nip_bendahara: pengaturan.nip_bendahara,
    nama_pengurus_barang: pengaturan.nama_pengurus_barang,
    nip_pengurus_barang: pengaturan.nip_pengurus_barang,
    alamat_sekolah: pengaturan.alamat_sekolah,
  };

  for (const [id, value] of Object.entries(fields)) {
    const el = document.getElementById(id);
    if (el) {
      el.value = value || "";
    }
  }
}

// Load referensi kegiatan
async function loadMasterKegiatan() {
  const listContainer = document.getElementById("master-list");
  const countSpan = document.getElementById("master-count");
  if (countSpan) countSpan.textContent = "—";
  if (listContainer) {
    listContainer.innerHTML = renderDataListState(
      "loading",
      "Memuat referensi kegiatan",
      "Menyiapkan data kegiatan yang tersimpan.",
    );
  }

  try {
    const filterValue = document.getElementById("master-scope-filter")?.value;
    const filter = scopeFilterParams(filterValue);
    const params = new URLSearchParams();
    if (filter.fiscal_year && filter.fiscal_year !== "unspecified") {
      params.set("fiscal_year", filter.fiscal_year);
    }
    if (filter.source_fund_id && filter.source_fund_id !== "unspecified") {
      params.set("source_fund_id", filter.source_fund_id);
    }
    const query = params.toString();
    const res = await apiFetch(
      `${API_BASE}/master-kegiatan${query ? `?${query}` : ""}`,
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Gagal memuat referensi kegiatan.");
    }
    if (!Array.isArray(data.data)) {
      throw new Error("Respons referensi kegiatan tidak valid.");
    }
    masterKegiatan = data.data;
    renderMasterKegiatan();
  } catch (err) {
    if (countSpan) countSpan.textContent = "—";
    if (listContainer) {
      listContainer.innerHTML = renderDataListState(
        "error",
        "Referensi kegiatan gagal dimuat",
        "Periksa koneksi aplikasi, lalu coba lagi.",
        "loadMasterKegiatan()",
      );
    }
    showToast("Error loading referensi kegiatan:", err);
  }
}

async function loadMasterBarangArkas(
  scope = null,
  force = false,
  includeAll = false,
) {
  const scoped =
    scope?.fiscal_year != null && scope?.source_fund_id != null;
  const latest = !scoped && !includeAll;
  const scopeKey = scoped
    ? `${Number(scope.fiscal_year)}:${String(scope.source_fund_id || "")}`
    : "";
  if (
    !force &&
    (masterBarangArkasLoaded ||
      (scoped && masterBarangArkasLoadedScopes.has(scopeKey)) ||
      (latest && masterBarangArkasLatestLoaded))
  ) {
    return;
  }

  const listContainer = document.getElementById("barang-list");
  const countSpan = document.getElementById("barang-count");
  if (countSpan) countSpan.textContent = "—";
  if (listContainer) {
    listContainer.innerHTML = renderDataListState(
      "loading",
      "Memuat referensi barang",
      "Menyiapkan data barang yang tersimpan.",
    );
  }

  try {
    const params = new URLSearchParams();
    if (scoped) {
      params.set("fiscal_year", String(scope.fiscal_year));
      params.set(
        "source_fund_id",
        String(scope.source_fund_id || "unspecified"),
      );
    } else if (latest) {
      params.set("latest_scope", "true");
    }
    const query = params.toString();
    const response = await apiFetch(
      `${API_BASE}/master-barang-arkas${query ? `?${query}` : ""}`,
    );
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.detail || "Gagal memuat referensi barang.");
    }
    if (!Array.isArray(result.data)) {
      throw new Error("Respons referensi barang tidak valid.");
    }
    if (scoped) {
      masterBarangArkas = replaceDraftRkasReferenceScope(
        masterBarangArkas,
        result.data,
        scope,
      );
      masterBarangArkasLoadedScopes.add(scopeKey);
    } else if (latest) {
      const latestScope = result.scopes?.[0] || result.data[0];
      if (latestScope) {
        masterBarangArkas = replaceDraftRkasReferenceScope(
          masterBarangArkas,
          result.data,
          latestScope,
        );
        masterBarangArkasLoadedScopes.add(
          `${Number(latestScope.fiscal_year)}:${String(latestScope.source_fund_id || "")}`,
        );
      } else if (!masterBarangArkasLoaded) {
        masterBarangArkas = [];
        masterBarangArkasLoadedScopes.clear();
      }
      masterBarangArkasLatestLoaded = true;
    } else {
      masterBarangArkas = result.data;
      masterBarangArkasLoaded = true;
    }
    if (!scoped && Array.isArray(result.scopes)) {
      masterBarangArkasScopes = result.scopes;
    } else if (scoped) {
      masterBarangArkasScopes = [
        ...masterBarangArkasScopes.filter(
          (item) =>
            Number(item.fiscal_year) !== Number(scope.fiscal_year) ||
            String(item.source_fund_id || "") !==
              String(scope.source_fund_id || ""),
        ),
        scope,
      ];
    }
    invalidateDraftRkasReferenceCaches();
    const scopeSelect = document.getElementById("barang-scope-filter");
    if (scopeSelect) {
      const previous = scopeSelect.value || "all";
      const scopesByKey = new Map(
        masterBarangArkasScopes.map((item) => [
          `${item.fiscal_year}:${item.source_fund_id}`,
          item,
        ]),
      );
      if (scoped) scopesByKey.set(scopeKey, scope);
      const scopes = [...scopesByKey.values()];
      scopeSelect.replaceChildren(
        new Option("Semua tahun / sumber dana", "all"),
        ...scopes.map(
          (item) =>
            new Option(
              `${item.fiscal_year} • ${item.source_fund_name || "Sumber dana"}`,
              scopeFilterValue(item),
            ),
        ),
      );
      const previousIsAvailable = [...scopeSelect.options].some(
        (option) => option.value === previous,
      );
      if (previous !== "all" && previousIsAvailable) {
        scopeSelect.value = previous;
      } else if (latest && scopes.length) {
        scopeSelect.value = scopeFilterValue(scopes[0]);
      } else if (
        previousIsAvailable &&
        (includeAll || scoped || previous === "all")
      ) {
        scopeSelect.value = previous;
      } else if (scopes.length) {
        scopeSelect.value = scopeFilterValue(scopes[0]);
      } else {
        scopeSelect.value = "all";
      }
    }
    renderMasterBarangArkas(0);
  } catch (error) {
    if (countSpan) countSpan.textContent = "—";
    if (listContainer) {
      listContainer.innerHTML = renderDataListState(
        "error",
        "Referensi barang gagal dimuat",
        "Periksa koneksi aplikasi, lalu coba lagi.",
        "loadMasterBarangArkas()",
      );
    }
    showToast("Error!", error.message || "Gagal memuat referensi barang.");
  }
}

async function changeMasterBarangScope() {
  const scopeSelect = document.getElementById("barang-scope-filter");
  const selectedScope = scopeSelect?.value || "all";
  if (selectedScope === "all") {
    await loadMasterBarangArkas(null, false, true);
  } else {
    await loadMasterBarangArkas(scopeFilterParams(selectedScope));
  }
  renderMasterBarangArkas(0);
}

// Save pengaturan
async function savePengaturan() {
  try {
    pengaturan.nama_sekolah = document.getElementById("nama_sekolah").value;
    pengaturan.nama_kepala_sekolah =
      document.getElementById("nama_kepala").value;
    pengaturan.nip_kepala_sekolah = document.getElementById("nip_kepala").value;
    pengaturan.nama_bendahara = document.getElementById("nama_bendahara").value;
    pengaturan.nip_bendahara = document.getElementById("nip_bendahara").value;
    pengaturan.nama_pengurus_barang = document.getElementById(
      "nama_pengurus_barang",
    ).value;
    pengaturan.nip_pengurus_barang = document.getElementById(
      "nip_pengurus_barang",
    ).value;
    pengaturan.alamat_sekolah = document.getElementById("alamat_sekolah").value;

    const res = await apiFetch(`${API_BASE}/pengaturan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pengaturan),
    });
    if (res.ok) {
      showToast("Berhasil!", "Pengaturan berhasil disimpan!");
    } else {
      showToast("Gagal!", "Gagal menyimpan pengaturan");
    }
  } catch (err) {
    showToast("Error!", "Error: " + err);
  }
}

// Gunakan window.namaFungsi agar pasti terbaca oleh HTML
window.updateFileList = function () {
  const input = document.getElementById("bkuFile");
  const display = document.getElementById("selected-files");
  if (!input || !display) return;

  // Bersihkan daftar sebelumnya
  display.innerHTML = "";

  if (input.files.length > 0) {
    // Validasi Maksimal 12
    if (input.files.length > 12) {
      showToast("Error!", "Maksimal 12 file!");
      try {
        input.value = "";
      } catch (e) {}
      return;
    }

    // Judul List (selaras dengan gaya BHP uploader)
    const title = document.createElement("div");
    title.style.cssText =
      "margin: 8px 0 6px 0; font-weight: bold; font-size: 13px; color: #333;";
    title.innerHTML = `${iconSvg("fileText", 14)} File Terpilih (${input.files.length}/12):`;
    display.appendChild(title);

    // Render Daftar File (gaya konsisten dengan BHP)
    Array.from(input.files).forEach((file, index) => {
      const item = document.createElement("div");
      item.style.cssText =
        "background: #f8f9fa; padding:8px 12px; margin-bottom:6px; border-radius:6px; display:flex; justify-content:space-between; align-items:center;";
      item.innerHTML = `<div style="overflow:hidden; white-space:nowrap; text-overflow:ellipsis; max-width:85%">${index + 1}. ${file.name}</div><div style="color:#666; font-size:12px">${(file.size / 1024).toFixed(0)} KB</div>`;
      display.appendChild(item);
    });
  }
};

// Extract Data BKU
async function uploadBKU() {
  const fileInput = document.getElementById("bkuFile");
  const files = fileInput.files;

  // 1. Validasi Minimal 1 File
  if (!files.length) {
    showToast("Error!", "Pilih file PDF terlebih dahulu!");
    return;
  }

  // 2. Validasi Maksimal 12 File
  if (files.length > 12) {
    showToast("Error!", "Maksimal pengunggahan adalah 12 file sekaligus!");
    return;
  }

  const formData = new FormData();

  // 3. Masukkan semua file ke dalam FormData
  // Kita gunakan key "files" (jamak) agar backend bisa menerima sebagai list
  for (let i = 0; i < files.length; i++) {
    formData.append("files", files[i]);
  }

  showToast("info!", `Sedang memproses ${files.length} file BKU...`);

  try {
    // Ganti endpoint jika perlu (sesuaikan dengan nama di backend Anda)
    const res = await apiFetch(`${API_BASE}/extract-bku`, {
      method: "POST",
      body: formData,
    });

    if (res.ok) {
      const result = await res.json();

      // Pastikan bkuData didefinisikan secara global jika ingin diakses fungsi lain
      bkuData = result.data;

      showToast(
        "Berhasil!",
        `Berhasil extract ${bkuData.transaksi.length} data BKU dari ${files.length} file.`,
      );

      renderBKUResult(null, true);
    } else {
      const err = await res.json();
      showToast("Error!", err.detail || "Error extract BKU");
    }
  } catch (err) {
    showToast("Error!", "Error: " + err);
  }
}

function chooseArkasSyncMode(context, transactionCount, taxCount, sourceName) {
  return new Promise((resolve) => {
    document
      .querySelectorAll(".ui-dialog-overlay")
      .forEach((overlay) => overlay.remove());

    const overlay = document.createElement("div");
    overlay.className = "ui-dialog-overlay ui-dialog-kind-confirm";
    const dialog = document.createElement("div");
    dialog.className = "ui-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const header = document.createElement("div");
    header.className = "ui-dialog-head";
    const title = document.createElement("h3");
    title.className = "ui-dialog-title";
    title.textContent = "Pilih cara sinkron ARKAS";
    header.appendChild(title);
    const body = document.createElement("div");
    body.className = "ui-dialog-body";
    const message = document.createElement("p");
    message.className = "ui-dialog-message";
    message.textContent =
      `Sumber: ${sourceName}. Ditemukan ${transactionCount} baris BPU/BNU dan ` +
      `${taxCount} baris pajak ` +
      `untuk ${scopeLabel(context)}. Sinkron hanya memengaruhi tahun, ` +
      "sumber dana, dan anggaran yang dipilih; data di luar lingkup tetap aman. ";
    body.appendChild(message);
    const footer = document.createElement("div");
    footer.className = "ui-dialog-foot";
    footer.style.flexWrap = "wrap";

    const finish = (mode) => {
      document.removeEventListener("keydown", handleKeydown, true);
      overlay.remove();
      resolve(mode);
    };
    const choices = [
      {
        mode: "replace_all",
        label: "Reset semua data",
        className: "btn btn-danger",
      },
      {
        mode: "keep",
        label: "Tambah baru, pertahankan data lama",
        className: "btn btn-outline-primary",
      },
      {
        mode: "update",
        label: "Perbarui data",
        className: "btn btn-success",
      },
    ];
    choices.forEach(({ mode, label, className }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.textContent = label;
      button.addEventListener("click", () => finish(mode));
      footer.appendChild(button);
    });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-secondary";
    cancel.textContent = "Batal";
    cancel.addEventListener("click", () => finish(null));
    footer.appendChild(cancel);

    function handleKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      }
    }

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(null);
    });
    dialog.append(header, body, footer);
    overlay.appendChild(dialog);
    document.addEventListener("keydown", handleKeydown, true);
    document.body.appendChild(overlay);
    footer.querySelector("button")?.focus();
  });
}

async function changeArkasDatabase() {
  if (typeof window.electronAPI?.selectArkasDatabase !== "function") {
    showToast(
      "Error!",
      "Pengaturan database ARKAS hanya tersedia di aplikasi desktop.",
    );
    return;
  }
  try {
    const selected = await window.electronAPI.selectArkasDatabase();
    if (selected.canceled) return;
    showToast(
      "Berhasil!",
      `Lokasi database ARKAS disimpan: ${selected.sourceName}.`,
    );
  } catch (error) {
    showToast("Error!", error.message || "Gagal menyimpan database ARKAS.");
  }
}

function chooseArkasContext(contexts, title = "Pilih konteks anggaran") {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "ui-dialog-overlay ui-dialog-kind-confirm";
    const dialog = document.createElement("div");
    dialog.className = "ui-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const header = document.createElement("div");
    header.className = "ui-dialog-head";
    const heading = document.createElement("h3");
    heading.className = "ui-dialog-title";
    heading.textContent = title;
    header.appendChild(heading);
    const body = document.createElement("div");
    body.className = "ui-dialog-body";
    const select = document.createElement("select");
    select.className = "form-control";
    select.style.width = "100%";
    contexts.forEach((context, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = scopeLabel(context);
      select.appendChild(option);
    });
    const currentYearIndex = contexts.findIndex(
      (item) => item.fiscal_year === new Date().getFullYear(),
    );
    if (currentYearIndex >= 0) select.value = String(currentYearIndex);
    body.appendChild(select);
    const footer = document.createElement("div");
    footer.className = "ui-dialog-foot";
    let finished = false;
    const finish = (selected) => {
      if (finished) return;
      finished = true;
      document.removeEventListener("keydown", handleKeydown, true);
      overlay.remove();
      resolve(selected);
    };
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "btn btn-primary";
    confirm.textContent = "Pilih";
    confirm.addEventListener("click", () =>
      finish(contexts[Number(select.value)] || null),
    );
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-secondary";
    cancel.textContent = "Batal";
    cancel.addEventListener("click", () => finish(null));
    footer.append(confirm, cancel);
    function handleKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      } else if (event.key === "Enter") {
        event.preventDefault();
        confirm.click();
      }
    }
    dialog.append(header, body, footer);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    document.addEventListener("keydown", handleKeydown, true);
    select.focus();
  });
}

function selectedArkasContext(filterId, contexts, requireBudget = true) {
  const value = document.getElementById(filterId)?.value || "all";
  if (value === "all" || value === "unspecified") return null;
  const filter = JSON.parse(decodeURIComponent(value));
  return (
    contexts.find(
      (context) =>
        String(context.fiscal_year) === String(filter.fiscal_year) &&
        String(context.source_fund_id || "") ===
          String(filter.source_fund_id || "") &&
        (!requireBudget ||
          String(context.budget_id || "") === String(filter.budget_id || "")),
    ) || null
  );
}

async function syncArkas(contextFilterId = "bku-scope-filter") {
  if (
    !window.electronAPI ||
    typeof window.electronAPI.readArkasTransactions !== "function" ||
    typeof window.electronAPI.readArkasTaxRecap !== "function"
  ) {
    showToast(
      "Error!",
      "Fitur Sinkron ARKAS hanya tersedia di aplikasi desktop.",
    );
    return;
  }

  const isTaxSync = contextFilterId === "pajak-scope-filter";
  const syncStatus = document.getElementById(
    isTaxSync ? "pajak-sync-status" : "bku-sync-status",
  );
  const releaseButton = setButtonBusy(
    document.getElementById(
      isTaxSync ? "btn-sync-pajak-arkas" : "btn-sync-bku-arkas",
    ),
    "Menyinkronkan ARKAS",
  );
  renderAsyncPanel(
    syncStatus,
    "loading",
    "Membaca database ARKAS",
    "Memuat cakupan anggaran yang tersedia.",
  );
  try {
    const catalog = await window.electronAPI.readArkasContexts();
    if (catalog.canceled) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    const contexts = catalog.contexts || [];
    if (!contexts.length) {
      renderAsyncPanel(
        syncStatus,
        "warning",
        "Data ARKAS tidak ditemukan",
        "Tidak ditemukan tahun, sumber dana, atau anggaran aktif.",
      );
      showToast(
        "Warning!",
        "Tidak ditemukan tahun, sumber dana, atau anggaran ARKAS aktif.",
      );
      return;
    }
    const contextIndex = new Map(
      [...fiscalContexts, ...contexts].map((item) => [
        `${item.fiscal_year}:${item.source_fund_id}:${item.budget_id}`,
        item,
      ]),
    );
    fiscalContexts = [...contextIndex.values()];
    populateFiscalScopeFilters();
    let context = selectedArkasContext(contextFilterId, contexts);
    if (!context) {
      renderAsyncPanel(
        syncStatus,
        "loading",
        "Pilih cakupan sinkronisasi",
        "Tentukan tahun, sumber dana, dan anggaran dari ARKAS.",
      );
      context = await chooseArkasContext(contexts);
    }
    if (!context) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    renderAsyncPanel(
      syncStatus,
      "loading",
      "Membaca transaksi dan pajak ARKAS",
      scopeLabel(context),
    );
    const filters = {
      fiscalYear: context.fiscal_year,
      sourceFundId: context.source_fund_id,
      budgetId: context.budget_id,
    };
    const [imported, importedTaxes] = await Promise.all([
      window.electronAPI.readArkasTransactions(filters),
      window.electronAPI.readArkasTaxRecap(filters),
    ]);
    if (imported.canceled || importedTaxes.canceled) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    if (!imported.transactions?.length && !importedTaxes.taxes?.length) {
      renderAsyncPanel(
        syncStatus,
        "warning",
        "Tidak ada transaksi atau pajak",
        `Tidak ditemukan data untuk ${scopeLabel(context)}.`,
      );
      showToast(
        "Warning!",
        `Tidak ditemukan transaksi BPU/BNU atau data pajak untuk ${scopeLabel(context)}.`,
      );
      return;
    }

    renderAsyncPanel(
      syncStatus,
      "loading",
      "Menunggu pilihan cara sinkronisasi",
      "Tentukan bagaimana data lama ditangani.",
    );
    const mode = await chooseArkasSyncMode(
      context,
      imported.returned || 0,
      importedTaxes.returned || 0,
      imported.sourceName,
    );
    if (!mode) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }

    if (
      mode === "replace_all" &&
      !(await UI.confirm(
        `Data BKU dan SPJ pada konteks ${scopeLabel(context)} akan diganti ` +
          "dengan data ARKAS. Data tahun, sumber dana, atau anggaran lain tetap dipertahankan. Lanjutkan?",
        {
          title: "Konfirmasi Hapus Semua Data BKU",
          okText: "Hapus dan Impor",
          danger: true,
        },
      ))
    ) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }

    renderAsyncPanel(
      syncStatus,
      "loading",
      "Menyimpan sinkronisasi ARKAS",
      `Menerapkan transaksi dan pajak untuk ${scopeLabel(context)}.`,
    );
    const response = await apiFetch(`${API_BASE}/transaksi/import-arkas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode,
        transaksi: imported.transactions || [],
        pajak: importedTaxes.taxes || [],
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.detail || "Gagal mengimpor data ARKAS.");
    }

    renderAsyncPanel(
      syncStatus,
      "loading",
      "Memuat ulang data terkait",
      "Memperbarui BKU, SPJ, dan rekap pajak.",
    );
    const draftRefreshed = await loadDraftRkas({
      refreshBku: true,
      syncContext: context,
    });
    await loadFiscalContexts();
    await loadDataBKU();
    await loadKwitansiList();
    await loadRekapPajak();
    const modeDescription = {
      replace_all: "Data pada konteks terpilih diganti",
      keep: "Data lama dipertahankan; NTPN kosong dilengkapi dari ARKAS",
      update: "Hanya item dengan waktu update ARKAS yang lebih baru diperbarui",
    }[mode];
    const draftRefreshMessage = draftRefreshed
      ? " Draft RKAS dihitung ulang berdasarkan BKU terbaru."
      : " Draft RKAS belum dapat dihitung ulang; buka Draft RKAS dan coba segarkan kembali.";
    renderAsyncPanel(
      syncStatus,
      "success",
      "Sinkronisasi ARKAS selesai",
      `${result.saved_count} transaksi disimpan dan data terkait diperbarui.${draftRefreshMessage}`,
    );
    showToast(
      !draftRefreshed ? "Warning!" : "Berhasil!",
      `${modeDescription}. ${result.saved_count} baris diimpor, ` +
        `${result.updated_count || 0} baris diperbarui, ` +
        `${result.deleted_count} baris diganti/dihapus, ` +
        `${result.skipped_count} baris dilewati. ` +
        `${result.saved_tax_count || 0} data pajak disimpan dan ` +
        `${result.updated_tax_count || 0} data pajak diperbarui. ` +
        `${result.synced_kwitansi_count} SPJ diperbarui dan ` +
        `${result.created_kwitansi_count} SPJ dibuat.${draftRefreshMessage}`,
    );
  } catch (error) {
    renderAsyncPanel(
      syncStatus,
      "error",
      "Sinkronisasi ARKAS gagal",
      error.message || "Gagal membaca database ARKAS.",
    );
    showToast("Error!", error.message || "Gagal membaca database ARKAS.");
  } finally {
    releaseButton();
  }
}

async function syncRkasData() {
  if (
    !window.electronAPI ||
    typeof window.electronAPI.readArkasRkasContexts !== "function" ||
    typeof window.electronAPI.readArkasBudget !== "function"
  ) {
    showToast(
      "Error!",
      "Fitur sinkronisasi RKAS hanya tersedia di aplikasi desktop.",
    );
    return;
  }

  const container = document.getElementById("rkas-sync-status");
  const releaseButton = setButtonBusy(
    document.getElementById("btn-sync-rkas"),
    "Menyinkronkan RKAS",
  );
  renderAsyncPanel(
    container,
    "loading",
    "Membaca database ARKAS",
    "Memuat daftar anggaran dan revisi aktif.",
  );
  try {
    const catalog = await window.electronAPI.readArkasRkasContexts();
    if (catalog.canceled) {
      renderAsyncPanel(container, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    const contexts = catalog.contexts || [];
    if (!contexts.length) {
      if (container) {
        renderAsyncPanel(
          container,
          "warning",
          "Anggaran RKAS tidak ditemukan",
          "Tidak ada data anggaran yang dapat disinkronkan.",
        );
      }
      showToast(
        "Warning!",
        "Tidak ditemukan anggaran RKAS yang dapat disinkronkan.",
      );
      return;
    }

    const data = [];
    for (let index = 0; index < contexts.length; index += 1) {
      const context = contexts[index];
      const currentScope = `${context.fiscal_year} • ${context.source_fund_name || "Sumber dana"} • ${context.revision_label || "Awal"}`;
      renderAsyncPanel(
        container,
        "loading",
        `Membaca anggaran ${index + 1} dari ${contexts.length}`,
        currentScope,
      );
      const budget = await window.electronAPI.readArkasBudget({
        fiscalYear: context.fiscal_year,
        sourceFundId: context.source_fund_id,
        budgetId: context.budget_id,
      });
      if (budget.canceled) {
        throw new Error(
          `Rincian RKAS ${scopeLabel(context)} tidak berhasil dibaca.`,
        );
      }
      data.push({
        ...context,
        items: budget.items || [],
      });
      renderAsyncPanel(
        container,
        "loading",
        `Rincian ${index + 1} dari ${contexts.length} selesai`,
        currentScope,
      );
    }

    renderAsyncPanel(
      container,
      "loading",
      "Menyimpan data RKAS",
      `${contexts.length} anggaran sedang disimpan ke database aplikasi.`,
    );
    const response = await apiFetch(`${API_BASE}/rkas/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    });
    const saved = await response.json();
    if (!response.ok || saved.status !== "success") {
      throw new Error(
        saved.detail || "Gagal menyimpan data RKAS ke database aplikasi.",
      );
    }

    draftRkasLoadedContextKey = "";
    await loadRkasContexts();
    rkasSelectedContext = null;
    rkasItems = [];
    const report = document.getElementById("rkas-report");
    if (report) report.innerHTML = "";
    renderAsyncPanel(
      container,
      "success",
      "Sinkronisasi RKAS selesai",
      `${saved.context_count} anggaran dan ${saved.item_count} rincian tersimpan.`,
    );
    showToast(
      "Berhasil!",
      `${saved.context_count} anggaran RKAS awal/revisi dari semua tahun dan ` +
        `${saved.item_count} rincian tersimpan di database aplikasi.`,
    );
    if (saved.restart_required) {
      const scopes = (saved.restart_scopes || [])
        .map(
          (scope) =>
            `${scope.fiscal_year} - ${scope.source_fund_name || "Sumber dana"}`,
        )
        .join(", ");
      await UI.alert(
        `Ditemukan ID anggaran ganda${scopes ? ` pada ${scopes}` : ""}. ` +
          "Data sinkronisasi sudah tersimpan. Simpan pekerjaan lain sebelum melanjutkan. " +
          "Aplikasi akan dimulai ulang dan data akan dirapikan otomatis.",
        {
          title: "Mulai ulang aplikasi diperlukan",
          tone: "warning",
          okText: "Mulai Ulang Sekarang",
        },
      );
      window.electronAPI.restartApplication();
    }
  } catch (error) {
    renderAsyncPanel(
      container,
      "error",
      "Sinkronisasi RKAS gagal",
      error.message || "Gagal menyinkronkan data RKAS.",
    );
    showToast("Error!", error.message || "Gagal menyinkronkan data RKAS.");
    await loadRkasContexts();
  } finally {
    releaseButton();
  }
}

function renderAsyncPanel(container, state, title, detail = "") {
  if (!container) return;
  container.innerHTML = renderAsyncStateMarkup({
    state,
    title,
    detail,
  });
}

function setButtonBusy(button, label) {
  if (!button) return () => {};
  const originalContent = button.innerHTML;
  const wasDisabled = button.disabled;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.innerHTML = `<span class="button-loading-spinner" aria-hidden="true"></span><span>${escapeSpjFormValue(label)}</span>`;
  return () => {
    button.disabled = wasDisabled;
    button.removeAttribute("aria-busy");
    button.innerHTML = originalContent;
  };
}

async function loadRkasContexts() {
  const container = document.getElementById("rkas-list");
  renderAsyncPanel(container, "loading", "Memuat RKAS tersimpan");
  try {
    const response = await apiFetch(`${API_BASE}/rkas`);
    const result = await response.json();
    if (!response.ok || result.status !== "success") {
      throw new Error(result.detail || "Gagal memuat data RKAS tersimpan.");
    }
    rkasContexts = result.data || [];
    renderRkasContexts();
  } catch (error) {
    renderAsyncPanel(
      container,
      "error",
      "Data RKAS tersimpan gagal dimuat",
      error.message || "Periksa koneksi aplikasi, lalu coba lagi.",
    );
    showToast("Error!", error.message || "Gagal memuat data RKAS tersimpan.");
  }
}

function renderRkasContexts() {
  const container = document.getElementById("rkas-list");
  if (!container) return;
  if (!rkasContexts.length) {
    container.innerHTML =
      '<div style="padding:24px;text-align:center;color:#64748b;">Belum ada data. Klik "Sinkron Data RKAS" untuk membaca database ARKAS.</div>';
    return;
  }

  const groups = groupRkasContexts(rkasContexts);
  container.innerHTML = `
    <div class="table-scroll">
      <table class="data-table">
        <thead><tr>
          <th>No</th><th>Tahun</th><th>Sumber Dana / Anggaran</th><th>Revisi Anggaran</th><th>Tampilkan</th>
        </tr></thead>
        <tbody>${groups
          .map(
            (group, index) => `
          <tr>
            <td>${index + 1}</td>
            <td>${idnEscapeHtml(group.fiscal_year)}</td>
            <td>${idnEscapeHtml(group.source_fund_name || "-")}</td>
            <td><select id="rkas-revision-${index}" class="form-control" aria-label="Pilih revisi RKAS ${idnEscapeHtml(group.fiscal_year)} ${idnEscapeHtml(group.source_fund_name || "")}">
              ${group.activeContext ? "" : '<option value="" selected>Pilih revisi anggaran</option>'}
              ${group.contexts
                .map(
                  (context) => `
                <option value="${idnEscapeHtml(context.budget_id)}"${context.budget_id === group.activeContext?.budget_id ? " selected" : ""}>${idnEscapeHtml(context.revision_label || "Awal")}${context.is_active === true ? "" : ""}</option>`,
                )
                .join("")}
            </select></td>
            <td><button class="btn btn-primary btn-sm" onclick="showRkasBudget(${index})">${iconSvg("eye", 14)} Tampilkan</button></td>
          </tr>`,
          )
          .join("")}</tbody>
      </table>
    </div>`;
}

async function showRkasBudget(index) {
  const group = groupRkasContexts(rkasContexts)[index];
  const selectedBudgetId = document.getElementById(
    `rkas-revision-${index}`,
  )?.value;
  const context = group?.contexts.find(
    (item) => String(item.budget_id) === String(selectedBudgetId),
  );
  if (!context) {
    showToast("Pilih revisi anggaran yang ingin ditampilkan.");
    return;
  }

  const report = document.getElementById("rkas-report");
  renderAsyncPanel(report, "loading", "Memuat rincian RKAS");
  try {
    const params = new URLSearchParams({
      fiscal_year: String(context.fiscal_year),
      source_fund_id: context.source_fund_id,
      budget_id: context.budget_id,
    });
    const response = await apiFetch(`${API_BASE}/rkas/items?${params}`);
    const result = await response.json();
    if (!response.ok || result.status !== "success") {
      throw new Error(result.detail || "Gagal memuat rincian RKAS tersimpan.");
    }
    rkasSelectedContext = result.context;
    rkasItems = result.data || [];
    rkasReportView = "tahunan";
    rkasSelectedMonth = "all";
    rkasSelectedStage = "all";
    rkasSelectedRecapPeriod = "tahunan";
    renderRkasReport();
  } catch (error) {
    renderAsyncPanel(
      report,
      "error",
      "Rincian RKAS gagal dimuat",
      error.message || "Gagal membaca rincian RKAS tersimpan.",
    );
    showToast("Error!", error.message || "Gagal membaca rincian RKAS.");
  }
}

function setRkasReportView(view) {
  if (!["tahunan", "tahapan", "bulanan", "rekap"].includes(view)) return;
  rkasReportView = view;
  renderRkasReport();
}

function setRkasMonth(month) {
  rkasSelectedMonth = month;
  renderRkasReport();
}

function setRkasStage(stage) {
  if (!["all", "1", "2"].includes(stage)) return;
  rkasSelectedStage = stage;
  renderRkasReport();
}

function setRkasRecapPeriod(period) {
  if (!["tahunan", "tahap-1", "tahap-2", "bulanan"].includes(period)) return;
  rkasSelectedRecapPeriod = period;
  renderRkasReport();
}

function renderRkasReport() {
  const container = document.getElementById("rkas-report");
  if (!container || !rkasSelectedContext) return;
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "Mei",
    "Jun",
    "Jul",
    "Agu",
    "Sep",
    "Okt",
    "Nov",
    "Des",
  ];
  const monthNames = [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
  ];
  const items = new Map();
  for (const row of rkasItems) {
    let item = items.get(row.item_id);
    if (!item) {
      item = {
        activityCode: row.activity_code,
        activityName: row.activity_name,
        accountCode: row.account_code,
        accountName: row.account_name,
        description: row.description,
        volume: 0,
        amount: 0,
        unit: new Set(),
      };
      items.set(row.item_id, item);
    }
    item.volume += Number(row.volume) || 0;
    item.amount += Number(row.amount) || 0;
    if (row.unit) item.unit.add(row.unit);
  }
  const entries = [...items.values()];
  for (const item of entries) {
    item.unitPrice = item.volume ? item.amount / item.volume : 0;
    item.unitLabel = [...item.unit].join(", ") || "-";
  }
  const aggregateRkasRows = (rows) => {
    const aggregated = new Map();
    for (const row of rows) {
      let item = aggregated.get(row.item_id);
      if (!item) {
        item = {
          activityCode: row.activity_code,
          activityName: row.activity_name,
          accountCode: row.account_code,
          accountName: row.account_name,
          description: row.description,
          volume: 0,
          amount: 0,
          unit: new Set(),
        };
        aggregated.set(row.item_id, item);
      }
      item.volume += Number(row.volume) || 0;
      item.amount += Number(row.amount) || 0;
      if (row.unit) item.unit.add(row.unit);
    }
    return [...aggregated.values()];
  };
  const contextLabel =
    `${rkasSelectedContext.fiscal_year} • ` +
    `${rkasSelectedContext.source_fund_name || "Sumber dana tidak tersedia"}`;

  let table = "";
  if (rkasReportView === "tahunan") {
    table = entries.length
      ? `<div class="table-scroll"><table class="data-table"><thead><tr>
          <th>No</th><th>Kode Kegiatan</th><th>Kegiatan</th><th>Kode Rekening</th><th>Uraian</th><th style="text-align:right;">Volume</th><th>Satuan</th><th style="text-align:right;">Harga Satuan</th><th style="text-align:right;">Anggaran Tahunan</th>
        </tr></thead><tbody>${entries
          .map(
            (item, index) => `<tr>
          <td>${index + 1}</td><td>${idnEscapeHtml(item.activityCode || "-")}</td>
          <td>${idnEscapeHtml(item.activityName || "-")}</td>
          <td>${idnEscapeHtml(item.accountCode)}${item.accountName ? `<br><small>${idnEscapeHtml(item.accountName)}</small>` : ""}</td>
          <td>${idnEscapeHtml(item.description || "-")}</td>
          <td style="text-align:right;white-space:nowrap;">${new Intl.NumberFormat("id-ID").format(item.volume)}</td>
          <td>${idnEscapeHtml(item.unitLabel)}</td>
          <td style="text-align:right;white-space:nowrap;">${formatRupiah(item.unitPrice)}</td>
          <td style="text-align:right;white-space:nowrap;">${formatRupiah(item.amount)}</td>
        </tr>`,
          )
          .join("")}</tbody></table></div>`
      : '<div style="padding:24px;text-align:center;color:#64748b;">Tidak ada rincian RKAS untuk anggaran ini.</div>';
  } else if (rkasReportView === "tahapan") {
    const stagedItems = rkasItems.filter((item) => {
      const month = Number(item.month);
      if (rkasSelectedStage === "1") return month >= 1 && month <= 6;
      if (rkasSelectedStage === "2") return month >= 7 && month <= 12;
      return true;
    });
    const stagedEntries = aggregateRkasRows(stagedItems).map((item) => ({
      ...item,
      unitPrice: item.volume ? item.amount / item.volume : 0,
      unitLabel: [...item.unit].join(", ") || "-",
    }));
    table = stagedEntries.length
      ? `<div class="table-scroll"><table class="data-table"><thead><tr>
          <th>No</th><th>Kode Kegiatan</th><th>Kegiatan</th><th>Kode Rekening</th><th>Uraian</th><th style="text-align:right;">Volume</th><th>Satuan</th><th style="text-align:right;">Harga Satuan</th><th style="text-align:right;">Anggaran Tahapan</th>
        </tr></thead><tbody>${stagedEntries
          .map(
            (item, index) => `<tr>
          <td>${index + 1}</td><td>${idnEscapeHtml(item.activityCode || "-")}</td>
          <td>${idnEscapeHtml(item.activityName || "-")}</td>
          <td>${idnEscapeHtml(item.accountCode)}${item.accountName ? `<br><small>${idnEscapeHtml(item.accountName)}</small>` : ""}</td>
          <td>${idnEscapeHtml(item.description || "-")}</td>
          <td style="text-align:right;white-space:nowrap;">${new Intl.NumberFormat("id-ID").format(item.volume)}</td>
          <td>${idnEscapeHtml(item.unitLabel)}</td>
          <td style="text-align:right;white-space:nowrap;">${formatRupiah(item.unitPrice)}</td>
          <td style="text-align:right;white-space:nowrap;">${formatRupiah(item.amount)}</td>
        </tr>`,
          )
          .join("")}</tbody></table></div>`
      : '<div style="padding:24px;text-align:center;color:#64748b;">Tidak ada rincian RKAS untuk tahapan ini.</div>';
  } else if (rkasReportView === "bulanan") {
    const monthlyItems = rkasItems.filter(
      (item) =>
        rkasSelectedMonth === "all" ||
        Number(item.month) === Number(rkasSelectedMonth),
    );
    table = monthlyItems.length
      ? `<div class="table-scroll"><table class="data-table"><thead><tr>
          <th>No</th><th>Bulan</th><th>Kode Kegiatan</th><th>Kegiatan</th><th>Kode Rekening</th><th>Uraian</th><th style="text-align:right;">Volume</th><th>Satuan</th><th style="text-align:right;">Harga Satuan</th><th style="text-align:right;">Anggaran</th>
        </tr></thead><tbody>${monthlyItems
          .map(
            (item, index) => `<tr>
          <td>${index + 1}</td><td>${months[item.month - 1] || "-"}</td>
          <td>${idnEscapeHtml(item.activity_code || "-")}</td><td>${idnEscapeHtml(item.activity_name || "-")}</td>
          <td>${idnEscapeHtml(item.account_code)}${item.account_name ? `<br><small>${idnEscapeHtml(item.account_name)}</small>` : ""}</td>
          <td>${idnEscapeHtml(item.description || "-")}</td>
          <td style="text-align:right;white-space:nowrap;">${new Intl.NumberFormat("id-ID").format(Number(item.volume) || 0)}</td>
          <td>${idnEscapeHtml(item.unit || "-")}</td>
          <td style="text-align:right;white-space:nowrap;">${formatRupiah(Number(item.unit_price) || 0)}</td>
          <td style="text-align:right;white-space:nowrap;font-weight:600;">${formatRupiah(Number(item.amount) || 0)}</td>
        </tr>`,
          )
          .join("")}</tbody></table></div>`
      : '<div style="padding:24px;text-align:center;color:#64748b;">Tidak ada rincian RKAS untuk anggaran ini.</div>';
  } else {
    let recapRows = rkasItems;
    if (rkasSelectedRecapPeriod === "tahap-1") {
      recapRows = rkasItems.filter(
        (item) => Number(item.month) >= 1 && Number(item.month) <= 6,
      );
    } else if (rkasSelectedRecapPeriod === "tahap-2") {
      recapRows = rkasItems.filter(
        (item) => Number(item.month) >= 7 && Number(item.month) <= 12,
      );
    } else if (
      rkasSelectedRecapPeriod === "bulanan" &&
      rkasSelectedMonth !== "all"
    ) {
      recapRows = rkasItems.filter(
        (item) => Number(item.month) === Number(rkasSelectedMonth),
      );
    }
    const recapEntries = aggregateRkasRows(recapRows).map((item) => ({
      ...item,
      unitPrice: item.volume ? item.amount / item.volume : 0,
      unitLabel: [...item.unit].join(", ") || "-",
    }));
    const summaries = [
      { key: "barang-jasa", label: "Barang dan Jasa" },
      { key: "modal", label: "Modal" },
      { key: "lainnya", label: "Lainnya" },
    ].map((category) => {
      const selected = recapEntries.filter((item) =>
        category.key === "barang-jasa"
          ? item.accountCode.startsWith("5.1")
          : category.key === "modal"
            ? item.accountCode.startsWith("5.2")
            : !item.accountCode.startsWith("5.1") &&
              !item.accountCode.startsWith("5.2"),
      );
      return {
        ...category,
        count: selected.length,
        amount: selected.reduce((sum, item) => sum + item.amount, 0),
      };
    });
    table = `<div class="table-scroll"><table class="data-table"><thead><tr>
      <th>No</th><th>Jenis Belanja</th><th>Jumlah Rincian</th><th style="text-align:right;">Total Anggaran</th>
    </tr></thead><tbody>${summaries
      .map(
        (summary, index) => `<tr>
      <td>${index + 1}</td><td>${summary.label}</td><td>${summary.count}</td>
      <td style="text-align:right;white-space:nowrap;">${formatRupiah(summary.amount)}</td>
    </tr>`,
      )
      .join("")}</tbody></table></div>`;
  }

  const views = [
    ["tahunan", "Tahunan"],
    ["tahapan", "Tahapan"],
    ["bulanan", "Bulanan"],
    ["rekap", "Rekap Barang/Jasa & Modal"],
  ];
  const recapPeriods = [
    ["tahunan", "Tahunan"],
    ["tahap-1", "Tahap 1: Jan-Jun"],
    ["tahap-2", "Tahap 2: Jul-Des"],
    ["bulanan", "Bulanan"],
  ];
  container.innerHTML = `
    <div class="card" style="margin-top:16px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
        <div><h3 style="margin:0;">RKAS ${idnEscapeHtml(contextLabel)}</h3><small style="color:#64748b;">${idnEscapeHtml(rkasSelectedContext.revision_label || "Awal")}</small></div>
        <div class="scope-filter-toolbar" style="margin:0;">
          ${views.map(([view, label]) => `<button class="btn ${rkasReportView === view ? "btn-primary" : "btn-secondary"} btn-sm" aria-pressed="${rkasReportView === view}" onclick="setRkasReportView('${view}')">${label}</button>`).join("")}
          ${rkasReportView === "bulanan" ? `<select class="form-control" aria-label="Filter bulan RKAS" onchange="setRkasMonth(this.value)"><option value="all"${rkasSelectedMonth === "all" ? " selected" : ""}>Semua bulan</option>${monthNames.map((month, index) => `<option value="${index + 1}"${String(index + 1) === rkasSelectedMonth ? " selected" : ""}>${month}</option>`).join("")}</select>` : ""}
          ${rkasReportView === "tahapan" ? `<select class="form-control" aria-label="Filter tahapan RKAS" onchange="setRkasStage(this.value)"><option value="all"${rkasSelectedStage === "all" ? " selected" : ""}>Semua Tahapan</option><option value="1"${rkasSelectedStage === "1" ? " selected" : ""}>Tahap 1: Januari-Juni</option><option value="2"${rkasSelectedStage === "2" ? " selected" : ""}>Tahap 2: Juli-Desember</option></select>` : ""}
        </div>
      </div>
      ${
        rkasReportView === "rekap"
          ? `
        <div class="scope-filter-toolbar" aria-label="Periode Rekap Barang/Jasa dan Modal">
          ${recapPeriods.map(([period, label]) => `<button class="btn ${rkasSelectedRecapPeriod === period ? "btn-primary" : "btn-secondary"} btn-sm" aria-pressed="${rkasSelectedRecapPeriod === period}" onclick="setRkasRecapPeriod('${period}')">${label}</button>`).join("")}
          ${rkasSelectedRecapPeriod === "bulanan" ? `<select class="form-control" aria-label="Bulan Rekap Barang/Jasa dan Modal" onchange="setRkasMonth(this.value)"><option value="all"${rkasSelectedMonth === "all" ? " selected" : ""}>Semua Bulan</option>${monthNames.map((month, index) => `<option value="${index + 1}"${String(index + 1) === rkasSelectedMonth ? " selected" : ""}>${month}</option>`).join("")}</select>` : ""}
        </div>`
          : ""
      }
      ${table}
    </div>`;
}

async function loadDraftRkas({ refreshBku = false, syncContext = null } = {}) {
  const contextSelect = document.getElementById("draft-rkas-context-filter");
  const container = document.getElementById("draft-rkas-list");
  if (!contextSelect || !container) return false;

  const previousContext = draftRkasContext;
  try {
    const contextsResponse = await apiFetch(`${API_BASE}/rkas`);
    const contextsResult = await contextsResponse.json();
    if (!contextsResponse.ok || contextsResult.status !== "success") {
      throw new Error(
        contextsResult.detail || "Gagal memuat pilihan anggaran RKAS.",
      );
    }
    rkasContexts = contextsResult.data || [];
    const selectableRkasContexts = latestActiveRkasContexts(rkasContexts);
    const previousValue =
      contextSelect.value ||
      (previousContext ? scopeFilterValue(previousContext) : "");
    contextSelect.replaceChildren(
      new Option("Pilih tahun / sumber dana / anggaran", ""),
      ...selectableRkasContexts.map(
        (context) =>
          new Option(
            `${context.fiscal_year} • ${context.source_fund_name || "Sumber dana"} • ${context.revision_label || "Awal"}`,
            scopeFilterValue(context),
          ),
      ),
    );
    if (
      previousValue &&
      [...contextSelect.options].some(
        (option) => option.value === previousValue,
      )
    ) {
      contextSelect.value = previousValue;
    } else if (selectableRkasContexts.length) {
      contextSelect.value = scopeFilterValue(selectableRkasContexts[0]);
    }
    if (syncContext) {
      const targetContext =
        selectableRkasContexts.find(
          (item) =>
            Number(item.fiscal_year) === Number(syncContext.fiscal_year) &&
            String(item.source_fund_id) ===
              String(syncContext.source_fund_id) &&
            String(item.budget_id) === String(syncContext.budget_id),
        ) ||
        selectableRkasContexts.find(
          (item) =>
            Number(item.fiscal_year) === Number(syncContext.fiscal_year) &&
            String(item.source_fund_id) ===
              String(syncContext.source_fund_id),
        );
      if (
        targetContext &&
        (!draftRkasDirty ||
          (previousContext &&
            scopeFilterValue(previousContext) ===
              scopeFilterValue(targetContext)))
      ) {
        contextSelect.value = scopeFilterValue(targetContext);
      }
    }

    if (!selectableRkasContexts.length) {
      if (draftRkasDirty && previousContext) {
        showToast(
          "Tidak ditemukan revisi RKAS aktif. Draft yang belum disimpan tetap dipertahankan.",
        );
        return false;
      }
      draftRkasContext = null;
      draftRkasLoadedContextKey = "";
      draftRkasItems = [];
      draftRkasBudget = 0;
      draftRkasBkuItems = [];
      draftRkasBkuHistoryWarning = "";
      draftRkasDirty = false;
      container.innerHTML = rkasContexts.length
        ? '<div style="padding:24px;text-align:center;color:#64748b;">Tidak ditemukan revisi RKAS aktif. Sinkronkan data RKAS terbaru.</div>'
        : '<div style="padding:24px;text-align:center;color:#64748b;">Belum ada data RKAS. Sinkronkan data RKAS terlebih dahulu.</div>';
      updateDraftRkasTotals();
      return false;
    }

    const selectedValue = contextSelect.value;
    if (
      draftRkasDirty &&
      previousContext &&
      selectedValue !== scopeFilterValue(previousContext) &&
      !(await UI.confirm(
        "Perubahan Draft RKAS belum disimpan. Ganti anggaran dan buang perubahan?",
        {
          title: "Ganti Anggaran RKAS",
          okText: "Ya, Lanjutkan",
        },
      ))
    ) {
      contextSelect.value = scopeFilterValue(previousContext);
      return false;
    }

    const scope = selectedValue ? scopeFilterParams(selectedValue) : null;
    const context = scope
      ? selectableRkasContexts.find(
          (item) =>
            Number(item.fiscal_year) === Number(scope.fiscal_year) &&
            String(item.source_fund_id) === String(scope.source_fund_id) &&
            String(item.budget_id) === String(scope.budget_id),
        )
      : null;
    if (!context) {
      draftRkasContext = null;
      draftRkasLoadedContextKey = "";
      draftRkasItems = [];
      draftRkasBudget = 0;
      draftRkasBkuItems = [];
      draftRkasBkuHistoryWarning = "";
      draftRkasDirty = false;
      container.innerHTML =
        '<div style="padding:24px;text-align:center;color:#64748b;">Pilih konteks RKAS untuk mulai membuat draft.</div>';
      updateDraftRkasTotals();
      return false;
    }

    if (draftRkasLoadedContextKey === selectedValue && !refreshBku) {
      draftRkasContext = context;
      return true;
    }

    if (
      draftRkasDirty &&
      previousContext &&
      scopeFilterValue(previousContext) === selectedValue &&
      !refreshBku
    ) {
      draftRkasContext = context;
      return true;
    }

    const preserveUnsavedDraft = Boolean(
      refreshBku &&
        draftRkasDirty &&
        previousContext &&
        scopeFilterValue(previousContext) === selectedValue,
    );
    const unsavedDraftRows = preserveUnsavedDraft
      ? draftRkasItems.map((item) => {
          const row = { ...item };
          delete row._base_item;
          return row;
        })
      : null;

    if (
      previousContext &&
      scopeFilterValue(previousContext) !== selectedValue
    ) {
      draftRkasItems = [];
      draftRkasBudget = 0;
      draftRkasBkuItems = [];
      draftRkasBkuHistoryWarning = "";
      draftRkasDirty = false;
      draftRkasLoadedContextKey = "";
    }
    draftRkasContext = context;
    draftRkasBkuItems = [];
    draftRkasBkuHistoryWarning = "";
    invalidateDraftRkasReferenceCaches();
    renderAsyncPanel(
      container,
      "loading",
      "Memuat pagu, referensi kegiatan, dan Draft RKAS",
      "Menyiapkan data untuk anggaran yang dipilih.",
    );
    const params = new URLSearchParams({
      fiscal_year: String(context.fiscal_year),
      source_fund_id: context.source_fund_id,
      budget_id: context.budget_id,
    });
    const activityParams = new URLSearchParams({
      fiscal_year: String(context.fiscal_year),
      source_fund_id: context.source_fund_id,
    });
    const bkuParams = new URLSearchParams({
      fiscal_year: String(context.fiscal_year),
      source_fund_id: context.source_fund_id,
    });
    const [budgetResponse, draftResponse, activitiesResponse, bkuResponse] =
      await Promise.all([
        apiFetch(`${API_BASE}/rkas/items?${params}`),
        apiFetch(`${API_BASE}/rkas/draft/items?${params}`),
        apiFetch(`${API_BASE}/master-kegiatan?${activityParams}`),
        apiFetch(`${API_BASE}/transaksi?${bkuParams}`),
      ]);
    const [budgetResult, draftResult, activitiesResult, bkuResult] =
      await Promise.all([
        budgetResponse.json(),
        draftResponse.json(),
        activitiesResponse.json(),
        bkuResponse.json(),
      ]);
    if (
      !budgetResponse.ok ||
      budgetResult.status !== "success" ||
      !draftResponse.ok ||
      draftResult.status !== "success" ||
      !activitiesResponse.ok ||
      activitiesResult.status !== "success" ||
      !bkuResponse.ok ||
      bkuResult.status !== "success" ||
      !Array.isArray(bkuResult.data)
    ) {
      throw new Error(
        budgetResult.detail ||
          draftResult.detail ||
          activitiesResult.detail ||
          bkuResult.detail ||
          "Gagal memuat pagu, referensi kegiatan, Draft RKAS, atau realisasi BKU.",
      );
    }
    draftRkasBkuItems = bkuResult.data;
    if (
      typeof window.electronAPI?.getArkasDatabaseInfo === "function" &&
      typeof window.electronAPI?.readArkasTransactions === "function"
    ) {
      const databaseInfo = await window.electronAPI.getArkasDatabaseInfo();
      if (databaseInfo.configured && databaseInfo.available) {
        const historyBkuResult = await window.electronAPI.readArkasTransactions(
          {
            fiscalYear: Number(context.fiscal_year),
            sourceFundId: context.source_fund_id,
            includeAllRevisions: true,
          },
        );
        if (historyBkuResult.canceled) {
          draftRkasBkuHistoryWarning =
            "Pembacaan BKU seluruh revisi dibatalkan; realisasi Draft mungkin belum lengkap.";
        } else if (Array.isArray(historyBkuResult.transactions)) {
          draftRkasBkuItems = historyBkuResult.transactions;
        } else {
          throw new Error("Data BKU historis dari ARKAS tidak valid.");
        }
      } else {
        draftRkasBkuHistoryWarning =
          "Database ARKAS belum tersedia; realisasi dari revisi lama mungkin belum termuat.";
      }
    } else {
      draftRkasBkuHistoryWarning =
        "BKU lintas revisi belum tersedia; realisasi Draft mungkin belum lengkap.";
    }
    const activityReferences = activitiesResult.data || [];
    const scopedActivities = activityReferences.filter(
      (activity) =>
        Number(activity.fiscal_year) === Number(context.fiscal_year) &&
        String(activity.source_fund_id) === String(context.source_fund_id),
    );
    const globalActivities = activityReferences.filter(
      (activity) =>
        activity.fiscal_year == null &&
        !String(activity.source_fund_id || "").trim(),
    );
    const rkasActivities = (budgetResult.data || []).map((item) => ({
      kode_kegiatan: item.activity_code,
      nama_kegiatan: item.activity_name,
    }));
    const activitiesByName = new Map();
    for (const activity of [
      ...scopedActivities,
      ...rkasActivities,
      ...globalActivities,
    ]) {
      const name = String(activity.nama_kegiatan || "").trim();
      if (!name || activitiesByName.has(name)) continue;
      activitiesByName.set(name, {
        kode_kegiatan: String(activity.kode_kegiatan || "").trim(),
        nama_kegiatan: name,
      });
    }
    draftRkasActivities = [...activitiesByName.values()];
    draftRkasBkuItems = enrichBkuActivityNames(draftRkasBkuItems, [
      ...scopedActivities,
      ...rkasActivities,
      ...globalActivities,
    ]);
    const detailTotal = (budgetResult.data || []).reduce(
      (total, item) => total + (Number(item.amount) || 0),
      0,
    );
    const syncedPagu = Number(budgetResult.context.pagu);
    draftRkasBudget =
      Number.isFinite(syncedPagu) && syncedPagu > 0 ? syncedPagu : detailTotal;
    const sourceRkasBaseItems = aggregateDraftRkasBaseItems(
      budgetResult.data || [],
    );
    draftRkasBaseItems = sourceRkasBaseItems;
    if (!masterBarangArkasLoaded) {
      await loadMasterBarangArkas({
        fiscal_year: context.fiscal_year,
        source_fund_id: context.source_fund_id,
        source_fund_name: context.source_fund_name,
      });
    }
    const savedDraftRows = preserveUnsavedDraft
      ? unsavedDraftRows
      : (draftResult.data || []).map((item) => ({
          ...item,
          activity_code:
            item.activity_code ||
            draftRkasActivities.find(
              (activity) =>
                activity.nama_kegiatan === (item.activity_name || ""),
            )?.kode_kegiatan ||
            "",
          activity_name: item.activity_name || "",
          explanation: item.explanation || "",
          nama_barang_custom: item.nama_barang_custom || "",
          monthly_volumes: Array.from(
            { length: 12 },
            (_, index) => Number(item.monthly_volumes?.[index]) || 0,
          ),
          unit_price:
            item.unit_price === null || item.unit_price === undefined
              ? null
              : Number(item.unit_price),
          is_removed: Boolean(item.is_removed),
        }));
    const initiallyCalculatedBaseItems = applyBkuRealizationsToRkasItems(
      sourceRkasBaseItems,
      draftRkasBkuItems,
      {
        fiscalYear: context.fiscal_year,
        sourceFundId: context.source_fund_id,
        budgetId: context.budget_id,
      },
    );
    const initialBaseById = new Map(
      initiallyCalculatedBaseItems.map((base) => [
        String(base.item_id || "").trim(),
        base,
      ]),
    );
    const plannedBaseItems = sourceRkasBaseItems.map((base) => {
      const sourceId = String(base.item_id || "").trim();
      const matchingRows = savedDraftRows.filter(
        (row) =>
          sourceId &&
          String(row.source_item_id || "").trim() === sourceId,
      );
      const savedRow =
        matchingRows.find(
          (row) =>
            normalizeDraftRkasNumber(row.unit_price) ===
            normalizeDraftRkasNumber(base.unit_price),
        ) ||
        matchingRows.find(
          (row) =>
            row.source_snapshot?.unit_price !== null &&
            row.source_snapshot?.unit_price !== undefined &&
            normalizeDraftRkasNumber(row.unit_price) ===
              normalizeDraftRkasNumber(row.source_snapshot.unit_price),
        ) ||
        matchingRows.find((row) => !row.is_removed) ||
        matchingRows[0];
      if (!savedRow) return base;

      const initialBase = initialBaseById.get(sourceId);
      const transactionMonthVolumes = Array(12).fill(0);
      for (const detail of initialBase?.bku_realization_details || []) {
        const monthIndex = Number(detail.transaction_month) - 1;
        if (monthIndex >= 0 && monthIndex < 12) {
          transactionMonthVolumes[monthIndex] +=
            Number(detail.volume) || 0;
        }
      }
      const savedVolumes = Array.from(
        { length: 12 },
        (_, index) => Number(savedRow.monthly_volumes?.[index]) || 0,
      );
      const sameVolumes = (left, right) =>
        left.every((volume, index) => volume === (Number(right[index]) || 0));
      const legacyRealizedRow =
        initialBase?.has_bku_realization &&
        savedVolumes.some(
          (volume, index) =>
            volume !== (Number(initialBase.monthly_volumes[index]) || 0),
        ) &&
        sameVolumes(savedVolumes, transactionMonthVolumes) &&
        (initialBase.bku_realization_details || []).some(
          (detail) =>
            normalizeDraftRkasNumber(savedRow.unit_price) ===
            normalizeDraftRkasNumber(detail.unit_price),
        );
      if (legacyRealizedRow) {
        return {
          ...base,
          monthly_volumes: [...initialBase.monthly_volumes],
          unit_price: base.unit_price,
        };
      }

      if (matchingRows.length > 1 && initialBase?.has_bku_realization) {
        const remainderRow = initialBase.has_bku_remainder
          ? matchingRows.find(
              (row) =>
                normalizeDraftRkasNumber(row.unit_price) ===
                normalizeDraftRkasNumber(base.unit_price),
            ) || matchingRows[0]
          : null;
        if (!remainderRow) {
          return {
            ...base,
            monthly_volumes: [...initialBase.monthly_volumes],
            unit_price: base.unit_price,
          };
        }
        return {
          ...base,
          monthly_volumes: base.monthly_volumes.map(
            (_, index) =>
              (Number(initialBase.bku_realization_monthly_volumes[index]) ||
                0) +
              (Number(remainderRow.monthly_volumes?.[index]) || 0),
          ),
          unit_price:
            remainderRow.unit_price === null ||
            remainderRow.unit_price === ""
              ? base.unit_price
              : Number(remainderRow.unit_price),
        };
      }

      return {
        ...base,
        monthly_volumes: savedVolumes,
        unit_price:
          savedRow.unit_price === null || savedRow.unit_price === ""
            ? base.unit_price
            : Number(savedRow.unit_price),
      };
    });
    draftRkasBaseItems = applyBkuRealizationsToRkasItems(
      plannedBaseItems,
      draftRkasBkuItems,
      {
        fiscalYear: context.fiscal_year,
        sourceFundId: context.source_fund_id,
        budgetId: context.budget_id,
      },
    );
    if (savedDraftRows.length || preserveUnsavedDraft) {
      const reconciledRemoved =
        !refreshBku && draftResult.source_synced_after_draft
          ? reconcileDeletedDraftRkasItemsAfterSync(
              savedDraftRows,
              findDraftRkasBaseItem,
            )
          : {
              items: savedDraftRows,
              removedCount: 0,
            };
      const reconciled = reconcileDraftRkasBkuRows(
        reconciledRemoved.items,
      );
      const merged = appendMissingDraftRkasBaseItems(
        reconciled.items,
        draftRkasBaseItems,
        findDraftRkasBaseItem,
        createDraftRkasItemsFromBaseItems,
      );
      draftRkasItems = merged.items;
      draftRkasDirty =
        preserveUnsavedDraft ||
        reconciledRemoved.removedCount > 0 ||
        reconciled.changed ||
        merged.addedCount > 0;
    } else {
      draftRkasItems = createDraftRkasItemsFromBaseItems();
      draftRkasDirty = false;
    }
    for (const item of draftRkasItems) {
      const base = item._base_item || findDraftRkasBaseItem(item);
      if (base) {
        const reference = findDraftRkasReferenceForBaseItem(base);
        if (!item.source_snapshot) {
          item.source_snapshot = draftRkasSourceIdentity(
            base,
            reference?.nama_barang || base.source_description,
            item.master_barang_arkas_id ?? reference?.id ?? null,
          );
          draftRkasDirty = true;
          item.id_barang =
            item.id_barang || reference?.id_barang || base.id_barang || "";
          item.kode_rekening =
            item.kode_rekening ||
            base.account_code ||
            reference?.kode_rekening ||
            "";
          item.nama_barang =
            item.nama_barang ||
            reference?.nama_barang ||
            base.source_description ||
            "";
        }
        item._base_item = base;
        item.satuan = item.satuan || base.unit || reference?.satuan || "";
        item.harga_terendah = reference?.harga_terendah ?? null;
        item.harga_tertinggi = reference?.harga_tertinggi ?? null;
        item.source_item_id = base.item_id;
      }
    }
    draftRkasLoadedContextKey = selectedValue;
    renderDraftRkas();
    return true;
  } catch (error) {
    container.innerHTML = `<div style="padding:24px;text-align:center;color:#b91c1c;">${escapeSpjFormValue(error.message || "Draft RKAS gagal dimuat.")}</div>`;
    renderAsyncPanel(
      container,
      "error",
      "Draft RKAS gagal dimuat",
      error.message || "Periksa koneksi aplikasi, lalu coba lagi.",
    );
    showToast("Error!", error.message || "Gagal memuat Draft RKAS.");
    return false;
  }
}

function normalizeDraftRkasCompareValue(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function normalizeDraftRkasNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function aggregateDraftRkasBaseItems(rows) {
  const grouped = new Map();
  for (const row of rows || []) {
    const itemId = String(row.item_id || "").trim();
    const key = draftRkasSourceItemKey(row);
    let item = grouped.get(key);
    if (!item) {
      item = {
        item_id: itemId,
        activity_code: row.activity_code || "",
        activity_name: row.activity_name || "",
        account_code: row.account_code || "",
        account_name: row.account_name || "",
        source_description: row.description || "",
        id_barang: row.id_barang || "",
        annual_volume:
          row.annual_volume == null ? null : Number(row.annual_volume),
        annual_amount:
          row.annual_amount == null ? null : Number(row.annual_amount),
        unit: row.unit || "",
        unit_price: Number(row.unit_price) || 0,
        monthly_volumes: Array(12).fill(0),
        monthly_amounts: Array(12).fill(0),
      };
      grouped.set(key, item);
    }
    const monthIndex = Number(row.month) - 1;
    if (monthIndex >= 0 && monthIndex < 12) {
      item.monthly_volumes[monthIndex] = Number(row.volume) || 0;
      item.monthly_amounts[monthIndex] = Number(row.amount) || 0;
    }
  }
  return [...grouped.values()];
}

function draftRkasEffectiveName(item) {
  return draftRkasArkasName(item).trim();
}

function findDraftRkasReferenceForBaseItem(baseItem) {
  if (!baseItem || typeof baseItem !== "object") return null;
  if (draftRkasBaseReferenceCache.has(baseItem)) {
    return draftRkasBaseReferenceCache.get(baseItem);
  }
  const reference = findDraftRkasMasterReference(
    baseItem,
    draftRkasSortedBarangReferences(),
    draftRkasContext,
  );
  draftRkasBaseReferenceCache.set(baseItem, reference);
  return reference;
}

function invalidateDraftRkasReferenceCaches() {
  draftRkasSortedBarangCache = null;
  draftRkasBaseReferenceCache = new WeakMap();
}

function createDraftRkasItemsFromBaseItems(baseItems = draftRkasBaseItems) {
  return baseItems.map((base) => {
    const reference = findDraftRkasReferenceForBaseItem(base);
    return {
      master_barang_arkas_id: reference?.id ?? null,
      source_item_id: base.item_id,
      id_barang: reference?.id_barang || base.id_barang || "",
      kode_rekening: base.account_code || reference?.kode_rekening || "",
      nama_barang:
        reference?.nama_barang ||
        base.source_description ||
        "",
      nama_barang_custom: "",
      source_snapshot: draftRkasSourceIdentity(
        base,
        reference?.nama_barang || base.source_description,
        reference?.id ?? null,
      ),
      satuan: base.unit || reference?.satuan || "",
      harga_terendah: reference?.harga_terendah ?? null,
      harga_tertinggi: reference?.harga_tertinggi ?? null,
      activity_code: base.activity_code,
      activity_name: base.activity_name,
      explanation: "",
      monthly_volumes: [...base.monthly_volumes],
      unit_price: base.unit_price,
      has_bku_realization: Boolean(base.has_bku_realization),
      has_bku_remainder: Boolean(base.has_bku_remainder),
      bku_realization_details: [...(base.bku_realization_details || [])],
      _base_item: base,
    };
  });
}

function draftRkasRowMatchesBku(item, base) {
  return (
    !item._removed &&
    normalizeDraftRkasNumber(item.unit_price) ===
      normalizeDraftRkasNumber(base.unit_price) &&
    Array.from(
      { length: 12 },
      (_, index) => Number(item.monthly_volumes?.[index]) || 0,
    ).every(
      (volume, index) => volume === (Number(base.monthly_volumes[index]) || 0),
    )
  );
}

function reconcileDraftRkasBkuRows(savedRows) {
  const rowsByBase = new Map();
  const baseByRow = new Map();
  let changed = false;
  for (const base of draftRkasBaseItems) {
    const sourceId = String(base.item_id || "").trim();
    const matchingRows = savedRows.filter((row) => {
      if (sourceId && String(row.source_item_id || "").trim() === sourceId) {
        return true;
      }
      return findDraftRkasBaseItem(row) === base;
    });
    if (!matchingRows.length) continue;
    for (const row of matchingRows) {
      baseByRow.set(row, base);
    }
    rowsByBase.set(base, matchingRows);
  }

  const reconciledByBase = new Map();
  for (const base of draftRkasBaseItems) {
    const matchingRows = rowsByBase.get(base) || [];
    if (!matchingRows.length) continue;
    if (!base.has_bku_realization) {
      reconciledByBase.set(
        base,
        matchingRows.map((row) => ({
          ...row,
          has_bku_realization: false,
          has_bku_remainder: false,
          bku_realization_details: [],
          _base_item: base,
        })),
      );
      continue;
    }

    const template =
      matchingRows.find(
        (row) =>
          normalizeDraftRkasNumber(row.unit_price) ===
          normalizeDraftRkasNumber(base.unit_price),
      ) ||
      matchingRows.find((row) => !row.is_removed) ||
      matchingRows[0];
    const templateMatchesBku = draftRkasRowMatchesBku(template, base);
    const generated = createDraftRkasItemsFromBaseItems([base])[0];
    const reconciled = {
      ...generated,
      ...template,
      monthly_volumes: [...base.monthly_volumes],
      unit_price: base.unit_price,
      has_bku_realization: true,
      has_bku_remainder: Boolean(base.has_bku_remainder),
      is_removed: false,
      _removed: false,
      bku_realization_details: [...(base.bku_realization_details || [])],
      _base_item: base,
    };
    if (
      matchingRows.length !== 1 ||
      !template ||
      !templateMatchesBku
    ) {
      changed = true;
    }
    reconciledByBase.set(base, [reconciled]);
  }

  const items = [];
  const emittedBases = new Set();
  for (const row of savedRows) {
    const base = baseByRow.get(row);
    if (!base) {
      items.push(row);
      continue;
    }
    if (base.has_bku_realization) {
      if (!emittedBases.has(base)) {
        items.push(...(reconciledByBase.get(base) || []));
        emittedBases.add(base);
      }
      continue;
    }
    items.push({ ...row, _base_item: base });
  }
  return { items, changed };
}

function findDraftRkasBaseItem(item) {
  if (!item || !draftRkasBaseItems.length) return null;
  const sourceItemId = String(item.source_item_id || "").trim();
  if (sourceItemId) {
    const sourceMatches = draftRkasBaseItems.filter(
      (base) => String(base.item_id || "").trim() === sourceItemId,
    );
    if (sourceMatches.length === 1) return sourceMatches[0];
  }
  const getBaseIdentity = (base) => {
    const reference = findDraftRkasReferenceForBaseItem(base);
    return draftRkasSourceIdentity(
      base,
      reference?.nama_barang || base.source_description,
    );
  };
  const draftIdentity = draftRkasIdentityForMatching(item);
  if (
    item._base_item &&
    draftRkasBaseItems.includes(item._base_item) &&
    draftRkasSyncIdentityMatches(
      draftIdentity,
      getBaseIdentity(item._base_item),
    )
  ) {
    return item._base_item;
  }
  const matches = draftRkasBaseItems.filter((base) =>
    draftRkasSyncIdentityMatches(draftIdentity, getBaseIdentity(base)),
  );
  return matches.length === 1 ? matches[0] : null;
}

function getDraftRkasChangeStatus(item) {
  if (!item) return { type: "unchanged" };
  const base = item._base_item || findDraftRkasBaseItem(item);
  if (item._removed || item.is_removed) return { type: "removed", base };
  if (!base) return { type: "new" };
  const draftVolumeValues = (item.monthly_volumes || []).map(
    (volume) => Number(volume) || 0,
  );
  const draftAnnualVolume = draftVolumeValues.reduce(
    (sum, volume) => sum + volume,
    0,
  );
  const baseAnnualVolume = base.monthly_volumes.reduce(
    (sum, volume) => sum + (Number(volume) || 0),
    0,
  );
  if (baseAnnualVolume > 0 && draftAnnualVolume === 0) {
    return {
      type: "removed",
      base,
      months: base.monthly_volumes.map(() => "removed"),
    };
  }

  const status = { type: "matched", base };
  const sourceSnapshot =
    item.source_snapshot || draftRkasSourceIdentity(base);
  status.activity =
    normalizeDraftRkasCompareValue(item.activity_name) !==
      normalizeDraftRkasCompareValue(sourceSnapshot.activity_name);
  status.account =
    normalizeDraftRkasCompareValue(item.kode_rekening) !==
    normalizeDraftRkasCompareValue(sourceSnapshot.account_code);
  const baseItemName = normalizeDraftRkasCompareValue(
    sourceSnapshot.display_item_name || sourceSnapshot.item_name,
  );
  const draftItemName = normalizeDraftRkasCompareValue(item.nama_barang);
  const sameItemId =
    normalizeDraftRkasCompareValue(item.id_barang) !== "" &&
    normalizeDraftRkasCompareValue(item.id_barang) ===
      normalizeDraftRkasCompareValue(sourceSnapshot.id_barang);
  const sameItemName =
    Boolean(draftItemName && baseItemName) && draftItemName === baseItemName;
  status.item = !sameItemId && !sameItemName;
  status.unit =
    normalizeDraftRkasCompareValue(item.satuan) !==
    normalizeDraftRkasCompareValue(sourceSnapshot.unit);
  status.price = hasDraftRkasPriceChange(
    item.unit_price,
    base.unit_price,
  );
  status.months = base.monthly_volumes.map((baseVolume, monthIndex) => {
    const draftVolume = Number(item.monthly_volumes?.[monthIndex]) || 0;
    if (baseVolume > 0 && draftVolume === 0) return "removed";
    if (draftVolume !== baseVolume) return "revised";
    return "";
  });
  status.amount =
    status.months.some((monthStatus) => monthStatus) ||
    status.price ||
    status.unit;
  return status;
}

function draftRkasLineAmount(item) {
  return calculateRkasDraftLineAmount(item);
}

function draftRkasLineMonthAmount(item, monthIndex) {
  return calculateRkasDraftMonthAmount(item, monthIndex);
}

const DEFAULT_DRAFT_RKAS_BOSP_COMPONENTS = [
  {
    code: "01",
    description: "",
    minimum_percent: null,
    maximum_percent: null,
    subactivities: [],
  },
];
let draftRkasBospSchoolType = "";
let draftRkasBospRules = structuredClone(DEFAULT_DRAFT_RKAS_BOSP_COMPONENTS);
let draftRkasBospRulesLoadedFor = "";
let draftRkasBospEditingRules = null;
let draftRkasBospExpandedComponents = new Set();
let draftRkasBospReferenceActivities = [];
let draftRkasBospReferenceActivitiesLoaded = false;

function draftRkasActivityCode(item) {
  const savedCode = String(
    item.activity_code || item.kode_kegiatan || "",
  ).trim();
  if (savedCode) return savedCode;
  return (
    draftRkasActivities.find(
      (activity) => activity.nama_kegiatan === (item.activity_name || ""),
    )?.kode_kegiatan || ""
  );
}

function draftRkasBospComponentCode(item) {
  const activityCode = draftRkasActivityCode(item);
  const segments = activityCode.split(/[./_-]+/).filter(Boolean);
  if (segments.length >= 2 && /^\d{1,2}$/.test(segments[1])) {
    return segments[1].padStart(2, "0");
  }
  const digits = activityCode.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(2, 4) : "";
}

function draftRkasBospActivityKey(activityCode) {
  return String(activityCode || "")
    .trim()
    .replace(/[./_-]+$/, "");
}

function draftRkasBospSubactivities(componentCode) {
  const normalizedCode = String(componentCode || "")
    .trim()
    .padStart(2, "0");
  const activities = new Map();
  const references = draftRkasActivities.length
    ? draftRkasActivities
    : draftRkasBospReferenceActivities;
  for (const activity of references) {
    if (draftRkasBospComponentCode(activity) !== normalizedCode) continue;
    const name = String(activity.nama_kegiatan || "").trim();
    const activityCode = String(activity.kode_kegiatan || "").trim();
    const activityKey = draftRkasBospActivityKey(activityCode);
    if (name && activityKey && !activities.has(activityKey)) {
      activities.set(activityKey, [name, activityCode]);
    }
  }
  return [...activities.values()];
}

function ensureDraftRkasBospSubactivityRules(component) {
  if (!Array.isArray(component.subactivities)) component.subactivities = [];
  for (const [, activityCode] of draftRkasBospSubactivities(component.code)) {
    const activityKey = draftRkasBospActivityKey(activityCode);
    if (
      !component.subactivities.some(
        (rule) => draftRkasBospActivityKey(rule.activity_code) === activityKey,
      )
    ) {
      component.subactivities.push({
        activity_code: activityKey,
        minimum_percent: null,
        maximum_percent: null,
      });
    }
  }
}

async function loadDraftRkasBospReferenceActivities() {
  if (draftRkasBospReferenceActivitiesLoaded) return;
  const response = await apiFetch(`${API_BASE}/master-kegiatan`);
  const result = await response.json();
  if (!response.ok || result.status !== "success") {
    throw new Error(result.detail || "Gagal memuat referensi kegiatan.");
  }
  draftRkasBospReferenceActivities = (result.data || [])
    .map((activity) => ({
      kode_kegiatan: String(activity.kode_kegiatan || "").trim(),
      nama_kegiatan: String(activity.nama_kegiatan || "").trim(),
    }))
    .filter((activity) => activity.kode_kegiatan && activity.nama_kegiatan);
  draftRkasBospReferenceActivitiesLoaded = true;
}

function draftRkasBospRuleStatus(amount, rule, budget) {
  const minimum = Number(rule.minimum_percent);
  const maximum = Number(rule.maximum_percent);
  const hasMinimum =
    rule.minimum_percent !== null &&
    rule.minimum_percent !== undefined &&
    rule.minimum_percent !== "";
  const hasMaximum =
    rule.maximum_percent !== null &&
    rule.maximum_percent !== undefined &&
    rule.maximum_percent !== "";
  if (!hasMinimum && !hasMaximum) return "Bebas";
  if (!budget) return "Pagu belum tersedia";
  if (hasMinimum && amount < (budget * minimum) / 100) {
    return `Kurang ${formatRupiah((budget * minimum) / 100 - amount)}`;
  }
  if (hasMaximum && amount > (budget * maximum) / 100) {
    return `Melebihi ${formatRupiah(amount - (budget * maximum) / 100)}`;
  }
  return "Sesuai ketentuan";
}

function draftRkasBospAggregateSubactivityRules(
  component,
  totalsByActivity,
  budget,
) {
  const references = draftRkasBospSubactivities(component.code);
  let minimumCount = 0;
  let maximumCount = 0;
  let configuredCount = 0;
  let minimumTotal = 0;
  let maximumTotal = 0;
  let minimumDeficit = 0;
  let maximumExcess = 0;

  for (const [, activityCode] of references) {
    const activityKey = draftRkasBospActivityKey(activityCode);
    const rule = (component.subactivities || []).find(
      (item) => draftRkasBospActivityKey(item.activity_code) === activityKey,
    );
    const hasMinimum =
      rule?.minimum_percent !== null &&
      rule?.minimum_percent !== undefined &&
      rule?.minimum_percent !== "";
    const hasMaximum =
      rule?.maximum_percent !== null &&
      rule?.maximum_percent !== undefined &&
      rule?.maximum_percent !== "";
    const amount = totalsByActivity.get(activityKey) || 0;

    if (hasMinimum) {
      minimumCount += 1;
      minimumTotal += Number(rule.minimum_percent);
      if (budget > 0) {
        minimumDeficit += Math.max(
          0,
          (budget * Number(rule.minimum_percent)) / 100 - amount,
        );
      }
    }
    if (hasMaximum) {
      maximumCount += 1;
      maximumTotal += Number(rule.maximum_percent);
      if (budget > 0) {
        maximumExcess += Math.max(
          0,
          amount - (budget * Number(rule.maximum_percent)) / 100,
        );
      }
    }
    if (hasMinimum || hasMaximum) configuredCount += 1;
  }

  return {
    totalCount: references.length,
    configuredCount,
    minimumCount,
    maximumCount,
    minimumDeficit,
    maximumExcess,
    minimumPercent: minimumCount ? minimumTotal : null,
    maximumPercent:
      references.length > 0 && maximumCount === references.length
        ? maximumTotal
        : null,
  };
}

function draftRkasBospComponentRows(
  components,
  totalsByComponent,
  countsByComponent,
  totalsByActivity,
  countsByActivity,
  budget,
  editing,
  startIndex = 0,
  totalComponentCount = components.length,
) {
  return components
    .map((component, localIndex) => {
      const index = startIndex + localIndex;
      const code = String(component.code || "")
        .trim()
        .padStart(2, "0");
      const amount = totalsByComponent.get(code) || 0;
      const subactivities = draftRkasBospSubactivities(code);
      const minimum = component.minimum_percent;
      const maximum = component.maximum_percent;
      const aggregateRules = draftRkasBospAggregateSubactivityRules(
        component,
        totalsByActivity,
        budget,
      );
      const hasComponentRule = minimum != null || maximum != null;
      const componentStatus = draftRkasBospRuleStatus(
        amount,
        { minimum_percent: minimum, maximum_percent: maximum },
        budget,
      );
      const hasComponentViolation =
        hasComponentRule &&
        componentStatus !== "Sesuai ketentuan" &&
        componentStatus !== "Bebas";
      const hasSubactivityRules = aggregateRules.configuredCount > 0;
      const subactivityStatus =
        budget <= 0
          ? "Pagu belum tersedia"
          : [
              aggregateRules.minimumDeficit > 0
                ? `Kurang ${formatRupiah(aggregateRules.minimumDeficit)}`
                : "",
              aggregateRules.maximumExcess > 0
                ? `Melebihi ${formatRupiah(aggregateRules.maximumExcess)}`
                : "",
            ]
              .filter(Boolean)
              .join("; ") || "Sesuai ketentuan";
      const hasSubactivityViolation =
        hasSubactivityRules && subactivityStatus !== "Sesuai ketentuan";
      const status =
        hasComponentViolation && hasSubactivityViolation
          ? componentStatus === "Pagu belum tersedia" &&
            subactivityStatus === "Pagu belum tersedia"
            ? componentStatus
            : `Komponen: ${componentStatus}; sub: ${subactivityStatus}`
          : hasComponentViolation
            ? componentStatus
            : hasSubactivityViolation
              ? `Sub: ${subactivityStatus}`
              : hasComponentRule || hasSubactivityRules
                ? "Sesuai ketentuan"
                : "Bebas";
      const aggregateMinimumNote =
        aggregateRules.minimumPercent === null
          ? ""
          : `<small class="draft-rkas-bosp-derived-rule">Agregat sub: ${aggregateRules.minimumPercent}% (${formatRupiah((budget * aggregateRules.minimumPercent) / 100)})</small>`;
      const aggregateMaximumNote =
        aggregateRules.maximumPercent !== null
          ? `<small class="draft-rkas-bosp-derived-rule">Agregat sub: ${aggregateRules.maximumPercent}% (${formatRupiah((budget * aggregateRules.maximumPercent) / 100)})</small>`
          : aggregateRules.maximumCount > 0
            ? `<small class="draft-rkas-bosp-derived-rule">Diterapkan pada ${aggregateRules.maximumCount}/${aggregateRules.totalCount} subkomponen</small>`
            : "";
      const minimumDisplay =
        minimum != null
          ? `${minimum}% (${formatRupiah((budget * Number(minimum)) / 100)})`
          : aggregateRules.minimumPercent == null
            ? "—"
            : `${aggregateRules.minimumPercent}% (total sub · ${formatRupiah((budget * aggregateRules.minimumPercent) / 100)})`;
      const maximumDisplay =
        maximum != null
          ? `${maximum}% (${formatRupiah((budget * Number(maximum)) / 100)})`
          : aggregateRules.maximumPercent != null
            ? `${aggregateRules.maximumPercent}% (total sub · ${formatRupiah((budget * aggregateRules.maximumPercent) / 100)})`
            : aggregateRules.maximumCount > 0
              ? `Diatur pada ${aggregateRules.maximumCount}/${aggregateRules.totalCount} subkomponen`
              : "—";
      const expanded = draftRkasBospExpandedComponents.has(index);
      const componentRow = `<tr>
        <td>${editing ? `<input class="form-control draft-rkas-bosp-input draft-rkas-bosp-code" maxlength="2" inputmode="numeric" aria-label="Nomor komponen" value="${idnEscapeHtml(code)}" oninput="updateDraftRkasBospComponent(${index},'code',this.value)" onchange="refreshDraftRkasBospComponentSubactivities(${index})">` : `<strong>${idnEscapeHtml(code)}</strong>`}</td>
        <td><div>${editing ? `<input class="form-control draft-rkas-bosp-input" aria-label="Uraian komponen" placeholder="Uraian komponen (opsional)" value="${idnEscapeHtml(component.description || "")}" oninput="updateDraftRkasBospComponent(${index},'description',this.value)">` : idnEscapeHtml(component.description || "Belum diisi")}</div><button type="button" class="draft-rkas-bosp-expand-button" aria-label="Tampilkan referensi kegiatan komponen ${idnEscapeHtml(code)}" aria-expanded="${expanded}" onclick="toggleDraftRkasBospSubactivities(${index})"><span class="draft-rkas-bosp-expand-arrow" aria-hidden="true">&gt;</span><span>${subactivities.length} sub komponen</span></button></td>
        <td class="draft-rkas-bosp-number">${formatRupiah(amount)}<small>${countsByComponent.get(code) || 0} baris</small></td>
        <td>${editing ? `<input class="form-control draft-rkas-bosp-input" type="number" min="0" max="100" step="0.1" aria-label="Batas minimal persen pagu" placeholder="Bebas" value="${minimum ?? ""}" oninput="updateDraftRkasBospComponent(${index},'minimum_percent',this.value)">` : minimumDisplay}${editing && minimum == null ? aggregateMinimumNote : ""}</td>
        <td>${editing ? `<input class="form-control draft-rkas-bosp-input" type="number" min="0" max="100" step="0.1" aria-label="Batas maksimal persen pagu" placeholder="Bebas" value="${maximum ?? ""}" oninput="updateDraftRkasBospComponent(${index},'maximum_percent',this.value)">` : maximumDisplay}${editing && maximum == null ? aggregateMaximumNote : ""}<small class="draft-rkas-bosp-status ${status === "Bebas" || status === "Sesuai ketentuan" ? "is-valid" : "is-warning"}">${idnEscapeHtml(status)}</small></td>
        ${editing ? `<td><button type="button" class="btn btn-danger btn-sm draft-rkas-bosp-delete-button" aria-label="Hapus komponen ${idnEscapeHtml(code)}" title="Hapus komponen" ${totalComponentCount <= 1 ? "disabled" : ""} onclick="removeDraftRkasBospComponent(${index})">${iconSvg("trash", 14)}</button></td>` : ""}
      </tr>`;
      const subactivityRows = expanded
        ? subactivities.length
          ? subactivities
              .map(([name, activityCode]) => {
                const activityKey = draftRkasBospActivityKey(activityCode);
                const subactivityIndex = (
                  component.subactivities || []
                ).findIndex(
                  (rule) =>
                    draftRkasBospActivityKey(rule.activity_code) ===
                    activityKey,
                );
                const rule = component.subactivities?.[subactivityIndex];
                const subactivityAmount =
                  totalsByActivity.get(activityKey) || 0;
                const hasMinimum =
                  rule?.minimum_percent !== null &&
                  rule?.minimum_percent !== undefined &&
                  rule?.minimum_percent !== "";
                const hasMaximum =
                  rule?.maximum_percent !== null &&
                  rule?.maximum_percent !== undefined &&
                  rule?.maximum_percent !== "";
                const subactivityStatus = draftRkasBospRuleStatus(
                  subactivityAmount,
                  rule || { minimum_percent: null, maximum_percent: null },
                  budget,
                );
                return `<tr class="draft-rkas-bosp-subactivity-row">
                  <td></td>
                  <td class="draft-rkas-bosp-subactivity-name"><code>${idnEscapeHtml(activityCode || "-")}</code> ${idnEscapeHtml(name)}</td>
                  <td class="draft-rkas-bosp-number">${formatRupiah(subactivityAmount)}<small>${countsByActivity.get(activityKey) || 0} baris</small></td>
                  <td>${editing ? `<input class="form-control draft-rkas-bosp-input" type="number" min="0" max="100" step="0.1" aria-label="Batas minimal persen pagu untuk ${idnEscapeHtml(name)}" placeholder="Bebas" value="${rule?.minimum_percent ?? ""}" oninput="updateDraftRkasBospSubactivity(${index},${subactivityIndex},'minimum_percent',this.value)">` : hasMinimum ? `${rule.minimum_percent}%` : "—"}</td>
                  <td>${editing ? `<input class="form-control draft-rkas-bosp-input" type="number" min="0" max="100" step="0.1" aria-label="Batas maksimal persen pagu untuk ${idnEscapeHtml(name)}" placeholder="Bebas" value="${rule?.maximum_percent ?? ""}" oninput="updateDraftRkasBospSubactivity(${index},${subactivityIndex},'maximum_percent',this.value)">` : hasMaximum ? `${rule.maximum_percent}%` : "—"}<small class="draft-rkas-bosp-status ${subactivityStatus === "Bebas" || subactivityStatus === "Sesuai ketentuan" ? "is-valid" : "is-warning"}">${idnEscapeHtml(subactivityStatus)}</small></td>
                  ${editing ? "<td></td>" : ""}
                </tr>`;
              })
              .join("")
          : `<tr class="draft-rkas-bosp-subactivity-row"><td></td><td colspan="${editing ? 5 : 4}" class="draft-rkas-bosp-muted">Tidak ada referensi kegiatan untuk kode komponen ini.</td></tr>`
        : "";
      return componentRow + subactivityRows;
    })
    .join("");
}

async function showDraftRkasBospRecap() {
  if (!draftRkasActivities.length && !draftRkasBospReferenceActivitiesLoaded) {
    try {
      await loadDraftRkasBospReferenceActivities();
    } catch (error) {
      showToast("Error!", error.message || "Gagal memuat referensi kegiatan.");
    }
  }
  const budget = Number(draftRkasBudget) || 0;
  const editing = draftRkasBospEditingRules !== null;
  const components = editing ? draftRkasBospEditingRules : draftRkasBospRules;
  const totalsByComponent = new Map(components.map(({ code }) => [code, 0]));
  const countsByComponent = new Map(components.map(({ code }) => [code, 0]));
  const totalsByActivity = new Map();
  const countsByActivity = new Map();
  let unclassifiedTotal = 0;
  let unclassifiedCount = 0;

  for (const item of activeDraftRkasItems()) {
    const componentCode = draftRkasBospComponentCode(item);
    const amount = draftRkasLineAmount(item);
    const activityKey = draftRkasBospActivityKey(draftRkasActivityCode(item));
    if (activityKey) {
      totalsByActivity.set(
        activityKey,
        (totalsByActivity.get(activityKey) || 0) + amount,
      );
      countsByActivity.set(
        activityKey,
        (countsByActivity.get(activityKey) || 0) + 1,
      );
    }
    if (totalsByComponent.has(componentCode)) {
      totalsByComponent.set(
        componentCode,
        totalsByComponent.get(componentCode) + amount,
      );
      countsByComponent.set(
        componentCode,
        countsByComponent.get(componentCode) + 1,
      );
    } else {
      unclassifiedTotal += amount;
      unclassifiedCount += 1;
    }
  }

  const componentRows = draftRkasBospComponentRows(
    components,
    totalsByComponent,
    countsByComponent,
    totalsByActivity,
    countsByActivity,
    budget,
    editing,
  );
  const unclassifiedRows = activeDraftRkasItems().filter(
    (item) => !totalsByComponent.has(draftRkasBospComponentCode(item)),
  );
  unclassifiedCount = unclassifiedRows.length;
  unclassifiedTotal = unclassifiedRows.reduce(
    (total, item) => total + draftRkasLineAmount(item),
    0,
  );
  const rulesLoaded =
    !draftRkasBospSchoolType ||
    draftRkasBospRulesLoadedFor === draftRkasBospSchoolType;

  showPopup(`
    <section class="draft-rkas-bosp-popup" role="dialog" aria-modal="true" aria-labelledby="draft-rkas-bosp-title">
      <header class="draft-rkas-bosp-header">
        <div class="draft-rkas-bosp-heading">
          <h3 id="draft-rkas-bosp-title">Rekap Penggunaan BOSP</h3>
          <p>Referensi kegiatan ditampilkan saat tanda <code>&gt;</code> pada uraian komponen dibuka; pencocokan memakai segmen kedua kode kegiatan.</p>
        </div>
        <label class="draft-rkas-bosp-school-control">
          Status sekolah
          <select class="form-control" onchange="setDraftRkasBospSchoolType(this.value)" ${editing ? "disabled" : ""}>
            <option value=""${draftRkasBospSchoolType ? "" : " selected"}>Pilih status sekolah</option>
            <option value="negeri"${draftRkasBospSchoolType === "negeri" ? " selected" : ""}>Negeri</option>
            <option value="swasta"${draftRkasBospSchoolType === "swasta" ? " selected" : ""}>Swasta</option>
          </select>
        </label>
        <div class="draft-rkas-bosp-header-actions">
          ${
            editing
              ? `<button type="button" class="btn btn-primary btn-sm draft-rkas-bosp-action-button" onclick="saveDraftRkasBospRules()" title="Simpan ketentuan">${iconSvg("save", 14)} Simpan Ketentuan</button>
                 <button type="button" class="btn btn-secondary btn-sm draft-rkas-bosp-action-button" onclick="cancelDraftRkasBospEdit()">Batal</button>`
              : `<button type="button" class="btn btn-secondary btn-sm draft-rkas-bosp-action-button" onclick="editDraftRkasBospRules()" ${!draftRkasBospSchoolType || !rulesLoaded ? "disabled" : ""} aria-label="Edit ketentuan rekap BOSP" title="${draftRkasBospSchoolType ? "Edit ketentuan" : "Pilih jenis sekolah untuk mengedit ketentuan"}">${iconSvg("edit", 15)} Edit Ketentuan</button>`
          }
          <button type="button" class="btn btn-secondary btn-sm draft-rkas-bosp-action-button draft-rkas-bosp-close-button" onclick="closePopup()" aria-label="Tutup rekap">Tutup</button>
        </div>
      </header>
      <div class="draft-rkas-bosp-budget">
        <span>Pagu terpilih</span><strong>${formatRupiah(budget)}</strong>
        <small>Batas minimal dan maksimal bersifat opsional; jika kosong berarti bebas. Batas diisi sebagai persentase pagu.</small>
      </div>
      <div class="draft-rkas-bosp-table-scroll">
        <table class="draft-rkas-bosp-table">
          <colgroup>
            <col class="draft-rkas-bosp-col-component">
            <col class="draft-rkas-bosp-col-description">
            <col class="draft-rkas-bosp-col-amount">
            <col class="draft-rkas-bosp-col-bound">
            <col class="draft-rkas-bosp-col-bound">
            ${editing ? '<col class="draft-rkas-bosp-col-action">' : ""}
          </colgroup>
          <thead><tr><th>Komponen</th><th>Uraian komponen</th><th>Jumlah Anggaran</th><th>Batas minimal (% pagu)</th><th>Batas maksimal (% pagu)</th>${editing ? "<th>Aksi</th>" : ""}</tr></thead>
          <tbody>${componentRows}
            <tr class="draft-rkas-bosp-unclassified">
              <td>—</td><td>Belum terklasifikasi (kode kegiatan tidak cocok dengan komponen yang diatur)</td>
              <td class="draft-rkas-bosp-number">${formatRupiah(unclassifiedTotal)}<small>${unclassifiedCount} baris</small></td>
              <td colspan="${editing ? 3 : 2}">Tidak dihitung ke dalam batas komponen</td>
            </tr>
          </tbody>
        </table>
      </div>
      ${editing ? `<div class="draft-rkas-bosp-add-row"><button type="button" class="btn btn-secondary btn-sm draft-rkas-bosp-action-button" onclick="addDraftRkasBospComponent()">${iconSvg("plus", 14)} Tambah komponen</button></div>` : ""}
    </section>`);
}

async function setDraftRkasBospSchoolType(value) {
  if (value !== "" && value !== "negeri" && value !== "swasta") return;
  draftRkasBospSchoolType = value;
  draftRkasBospEditingRules = null;
  draftRkasBospExpandedComponents.clear();
  if (!value) {
    draftRkasBospRules = structuredClone(DEFAULT_DRAFT_RKAS_BOSP_COMPONENTS);
    draftRkasBospRulesLoadedFor = "";
    showDraftRkasBospRecap();
    return;
  }
  draftRkasBospRules = structuredClone(DEFAULT_DRAFT_RKAS_BOSP_COMPONENTS);
  draftRkasBospRulesLoadedFor = "";
  try {
    const response = await apiFetch(
      `${API_BASE}/rkas/draft/bosp-rules?school_type=${encodeURIComponent(value)}`,
    );
    const result = await response.json();
    if (!response.ok || result.status !== "success") {
      throw new Error(result.detail || "Gagal memuat ketentuan rekap BOSP.");
    }
    draftRkasBospRules = result.components || [];
    draftRkasBospRulesLoadedFor = value;
  } catch (error) {
    draftRkasBospRulesLoadedFor = "";
    showToast("Error!", error.message || "Gagal memuat ketentuan rekap BOSP.");
  }
  showDraftRkasBospRecap();
}

function editDraftRkasBospRules() {
  if (
    !draftRkasBospSchoolType ||
    draftRkasBospRulesLoadedFor !== draftRkasBospSchoolType
  ) {
    showToast(
      "Warning!",
      "Pilih status sekolah dan muat ketentuannya terlebih dahulu.",
    );
    return;
  }
  draftRkasBospEditingRules = structuredClone(draftRkasBospRules);
  draftRkasBospEditingRules.forEach(ensureDraftRkasBospSubactivityRules);
  showDraftRkasBospRecap();
}

function updateDraftRkasBospComponent(index, field, value) {
  const component = draftRkasBospEditingRules?.[index];
  if (
    !component ||
    !["code", "description", "minimum_percent", "maximum_percent"].includes(
      field,
    )
  )
    return;
  component[field] =
    field === "minimum_percent" || field === "maximum_percent"
      ? value === ""
        ? null
        : Number(value)
      : value;
}

function refreshDraftRkasBospComponentSubactivities(index) {
  const component = draftRkasBospEditingRules?.[index];
  if (!component) return;
  ensureDraftRkasBospSubactivityRules(component);
}

function updateDraftRkasBospSubactivity(
  componentIndex,
  subactivityIndex,
  field,
  value,
) {
  const subactivity =
    draftRkasBospEditingRules?.[componentIndex]?.subactivities?.[
      subactivityIndex
    ];
  if (!subactivity || !["minimum_percent", "maximum_percent"].includes(field)) {
    return;
  }
  subactivity[field] = value === "" ? null : Number(value);
}

function insertDraftRkasBospComponentRow(index) {
  const tableBody = document.querySelector(".draft-rkas-bosp-table tbody");
  const unclassifiedRow = tableBody?.querySelector(
    ".draft-rkas-bosp-unclassified",
  );
  const component = draftRkasBospEditingRules?.[index];
  if (!tableBody || !unclassifiedRow || !component) return false;

  const code = String(component.code || "")
    .trim()
    .padStart(2, "0");
  let amount = 0;
  let count = 0;
  for (const item of activeDraftRkasItems()) {
    if (draftRkasBospComponentCode(item) !== code) continue;
    amount += draftRkasLineAmount(item);
    count += 1;
  }
  const rows = draftRkasBospComponentRows(
    [component],
    new Map([[code, amount]]),
    new Map([[code, count]]),
    new Map(),
    new Map(),
    Number(draftRkasBudget) || 0,
    true,
    index,
    draftRkasBospEditingRules.length,
  );
  const pendingRows = document.createElement("tbody");
  pendingRows.innerHTML = rows;
  const newRow = pendingRows.firstElementChild;
  if (!newRow) return false;
  tableBody.insertBefore(newRow, unclassifiedRow);
  tableBody
    .querySelectorAll(".draft-rkas-bosp-delete-button")
    .forEach((button) => {
      button.disabled = draftRkasBospEditingRules.length <= 1;
    });

  const configuredCodes = new Set(
    draftRkasBospEditingRules.map((item) =>
      String(item.code || "")
        .trim()
        .padStart(2, "0"),
    ),
  );
  const unclassifiedItems = activeDraftRkasItems().filter(
    (item) => !configuredCodes.has(draftRkasBospComponentCode(item)),
  );
  const unclassifiedAmount = unclassifiedItems.reduce(
    (total, item) => total + draftRkasLineAmount(item),
    0,
  );
  const amountCell = unclassifiedRow.querySelector(".draft-rkas-bosp-number");
  if (amountCell) {
    amountCell.innerHTML = `${formatRupiah(unclassifiedAmount)}<small>${unclassifiedItems.length} baris</small>`;
  }

  newRow.scrollIntoView({ block: "nearest" });
  const codeInput = newRow.querySelector(".draft-rkas-bosp-code");
  codeInput?.focus();
  codeInput?.select();
  return true;
}

function addDraftRkasBospComponent() {
  if (!draftRkasBospEditingRules) return;
  const usedCodes = new Set(
    draftRkasBospEditingRules.map((component) =>
      String(component.code || "")
        .trim()
        .padStart(2, "0"),
    ),
  );
  let nextCode = "";
  for (let code = 1; code <= 99; code += 1) {
    const candidate = String(code).padStart(2, "0");
    if (!usedCodes.has(candidate)) {
      nextCode = candidate;
      break;
    }
  }
  if (!nextCode) {
    showToast("Warning!", "Semua nomor komponen 01 sampai 99 sudah digunakan.");
    return;
  }
  const component = {
    code: nextCode,
    description: "",
    minimum_percent: null,
    maximum_percent: null,
    subactivities: [],
  };
  ensureDraftRkasBospSubactivityRules(component);
  draftRkasBospEditingRules.push(component);
  if (!insertDraftRkasBospComponentRow(draftRkasBospEditingRules.length - 1)) {
    draftRkasBospEditingRules.pop();
    showToast("Error!", "Baris komponen baru tidak dapat ditampilkan.");
  }
}

function removeDraftRkasBospComponent(index) {
  if (!draftRkasBospEditingRules || draftRkasBospEditingRules.length <= 1)
    return;
  draftRkasBospEditingRules.splice(index, 1);
  draftRkasBospExpandedComponents = new Set(
    [...draftRkasBospExpandedComponents]
      .filter((expandedIndex) => expandedIndex !== index)
      .map((expandedIndex) =>
        expandedIndex > index ? expandedIndex - 1 : expandedIndex,
      ),
  );
  showDraftRkasBospRecap();
}

function toggleDraftRkasBospSubactivities(index) {
  if (draftRkasBospExpandedComponents.has(index)) {
    draftRkasBospExpandedComponents.delete(index);
  } else {
    draftRkasBospExpandedComponents.add(index);
  }
  showDraftRkasBospRecap();
}

function cancelDraftRkasBospEdit() {
  draftRkasBospEditingRules = null;
  showDraftRkasBospRecap();
}

async function saveDraftRkasBospRules() {
  if (!draftRkasBospSchoolType || !draftRkasBospEditingRules) return;
  const components = [];
  for (const component of draftRkasBospEditingRules) {
    const code = String(component.code || "")
      .trim()
      .padStart(2, "0");
    const subactivities = [];
    for (const [, activityCode] of draftRkasBospSubactivities(code)) {
      const activityKey = draftRkasBospActivityKey(activityCode);
      const subactivity = (component.subactivities || []).find(
        (rule) => draftRkasBospActivityKey(rule.activity_code) === activityKey,
      );
      const minimum = subactivity?.minimum_percent ?? null;
      const maximum = subactivity?.maximum_percent ?? null;
      const invalidMinimum =
        minimum !== null &&
        (!Number.isFinite(minimum) || minimum < 0 || minimum > 100);
      const invalidMaximum =
        maximum !== null &&
        (!Number.isFinite(maximum) || maximum < 0 || maximum > 100);
      if (
        invalidMinimum ||
        invalidMaximum ||
        (minimum !== null && maximum !== null && minimum > maximum)
      ) {
        showToast(
          "Warning!",
          `Periksa batas persentase kegiatan ${activityCode}; nilai harus 0–100 dan minimal tidak boleh melebihi maksimal.`,
        );
        return;
      }
      subactivities.push({
        activity_code: activityKey,
        minimum_percent: minimum,
        maximum_percent: maximum,
      });
    }
    components.push({
      ...component,
      code,
      description: String(component.description || "").trim(),
      subactivities,
    });
  }
  try {
    const response = await apiFetch(`${API_BASE}/rkas/draft/bosp-rules`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        school_type: draftRkasBospSchoolType,
        components,
      }),
    });
    const result = await response.json();
    if (!response.ok || result.status !== "success") {
      throw new Error(result.detail || "Gagal menyimpan ketentuan rekap BOSP.");
    }
    draftRkasBospRules = result.components;
    draftRkasBospRulesLoadedFor = draftRkasBospSchoolType;
    draftRkasBospEditingRules = null;
    showToast("Berhasil!", "Ketentuan rekap BOSP berhasil disimpan.");
    showDraftRkasBospRecap();
  } catch (error) {
    showToast(
      "Error!",
      error.message || "Gagal menyimpan ketentuan rekap BOSP.",
    );
  }
}

function updateDraftRkasTotals(itemIndex = null) {
  let total = 0;
  let stageOneTotal = 0;
  let stageTwoTotal = 0;
  for (const item of activeDraftRkasItems()) {
    for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
      const monthAmount = draftRkasLineMonthAmount(item, monthIndex);
      if (monthIndex < 6) {
        stageOneTotal += monthAmount;
      } else {
        stageTwoTotal += monthAmount;
      }
    }
    total += draftRkasLineAmount(item);
  }
  const paguElement = document.getElementById("draft-rkas-pagu");
  const totalElement = document.getElementById("draft-rkas-total");
  const paguSavingsElement = document.getElementById("draft-rkas-pagu-savings");
  const bkuWarningElement = document.getElementById(
    "draft-rkas-pagu-bku-warning",
  );
  const stageOneElement = document.getElementById("draft-rkas-stage-one");
  const stageTwoElement = document.getElementById("draft-rkas-stage-two");
  const remainingElement = document.getElementById("draft-rkas-remaining");
  const balance = calculateRkasPaguBalance(draftRkasBudget, total);
  const adjustedPagu = balance.adjustedPagu;
  if (paguElement) paguElement.textContent = formatRupiah(draftRkasBudget);
  if (paguSavingsElement) {
    paguSavingsElement.textContent = `Selisih Pagu: +${formatRupiah(balance.paguDifference)}`;
  }
  if (bkuWarningElement) {
    bkuWarningElement.textContent = draftRkasBkuHistoryWarning;
    bkuWarningElement.hidden = !draftRkasBkuHistoryWarning;
  }
  if (totalElement) totalElement.textContent = formatRupiah(total);
  const stagePercentDenominator = adjustedPagu;
  const stageOnePercent = calculateRkasStagePercent(
    stageOneTotal,
    stagePercentDenominator,
  );
  const stageTwoPercent = calculateRkasStagePercent(
    stageTwoTotal,
    stagePercentDenominator,
  );
  const stageOneDeviation = stageOnePercent - 50;
  const stageTwoDeviation = stageTwoPercent - 50;
  if (stageOneElement) {
    stageOneElement.textContent = formatRupiah(stageOneTotal);
    const warning = document.getElementById("draft-rkas-stage-one-warning");
    const deviates = Math.abs(stageOneDeviation) >= 0.05;
    stageOneElement.parentElement.classList.toggle(
      "is-stage-deviation",
      deviates,
    );
    if (warning) {
      warning.hidden = stagePercentDenominator <= 0;
      warning.textContent = deviates
        ? `${stageOnePercent.toLocaleString("id-ID", {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          })}% `
        : `${stageOnePercent.toLocaleString("id-ID", {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          })}% `;
    }
  }
  if (stageTwoElement) {
    stageTwoElement.textContent = formatRupiah(stageTwoTotal);
    const warning = document.getElementById("draft-rkas-stage-two-warning");
    const deviates = Math.abs(stageTwoDeviation) >= 0.05;
    stageTwoElement.parentElement.classList.toggle(
      "is-stage-deviation",
      deviates,
    );
    if (warning) {
      warning.hidden = stagePercentDenominator <= 0;
      warning.textContent = deviates
        ? `${stageTwoPercent.toLocaleString("id-ID", {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          })}% `
        : `${stageTwoPercent.toLocaleString("id-ID", {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          })}% `;
    }
  }
  if (remainingElement) {
    remainingElement.textContent = formatRupiah(balance.remaining);
  }
  if (Number.isInteger(itemIndex) && draftRkasItems[itemIndex]) {
    const amountElement = document.getElementById(
      `draft-rkas-amount-${itemIndex}`,
    );
    if (amountElement) {
      amountElement.textContent = formatRupiah(
        draftRkasLineAmount(draftRkasItems[itemIndex]),
      );
    }
  }
  const footerTotal = document.getElementById("draft-rkas-footer-total");
  if (footerTotal) footerTotal.textContent = formatRupiah(total);
}

function handleDraftRkasCellNavigation(event) {
  if (!(event.target instanceof Element)) return;
  const table = event.target.closest(".draft-rkas-table");
  if (event.key === "Enter" && table) {
    const pickerTrigger = event.target.closest(
      ".draft-rkas-activity-trigger, .draft-rkas-item-trigger",
    );
    if (pickerTrigger) {
      event.preventDefault();
      pickerTrigger.click();
    }
    return;
  }
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key))
    return;
  const currentCell = event.target.closest("td");
  const currentRow = currentCell?.parentElement;
  const body = currentRow?.parentElement;
  if (
    !table ||
    !currentCell ||
    !currentRow ||
    body?.tagName !== "TBODY" ||
    (!currentRow.matches("[data-draft-rkas-row]") &&
      !currentRow.classList.contains("draft-rkas-add-row"))
  ) {
    return;
  }

  if (
    (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
    (event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLInputElement &&
        ["text", "search", "url", "email", "tel"].includes(event.target.type)))
  ) {
    const { selectionStart, selectionEnd, value } = event.target;
    if (
      selectionStart !== selectionEnd ||
      (event.key === "ArrowLeft" && selectionStart > 0) ||
      (event.key === "ArrowRight" && selectionEnd < value.length)
    ) {
      return;
    }
  }

  if (
    event.target instanceof HTMLSelectElement &&
    (event.key === "ArrowUp" || event.key === "ArrowDown")
  ) {
    return;
  }
  if (
    event.target instanceof HTMLInputElement &&
    event.target === draftRkasActiveSuggestionInput &&
    !document.getElementById("draft-rkas-suggestion-popover")?.hidden &&
    (event.key === "ArrowUp" || event.key === "ArrowDown")
  ) {
    return;
  }

  const rows = [...body.rows].filter(
    (row) =>
      !row.hidden &&
      (row.matches("[data-draft-rkas-row]") ||
        row.classList.contains("draft-rkas-add-row")),
  );
  const rowIndex = rows.indexOf(currentRow);
  let destinationCell = null;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    destinationCell = currentRow.cells[currentCell.cellIndex + direction];
  } else {
    const direction = event.key === "ArrowUp" ? -1 : 1;
    const destinationRow = rows[rowIndex + direction];
    destinationCell = destinationRow
      ? destinationRow.cells[
          destinationRow.cells.length === 1 &&
          destinationRow.cells[0].colSpan > 1
            ? 0
            : currentCell.cellIndex
        ]
      : null;
  }

  if (!destinationCell) return;
  const destination =
    destinationCell.querySelector(
      "input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)",
    ) || destinationCell;
  if (destination === destinationCell) {
    destination.setAttribute("tabindex", "-1");
  }
  event.preventDefault();
  destination.focus();
  destinationCell.scrollIntoView({ block: "nearest", inline: "nearest" });
}

document.addEventListener("keydown", handleDraftRkasCellNavigation);

function isDraftRkasFullyRealized(item) {
  if (!item?.has_bku_realization) return false;
  const hasRemainder = (item.monthly_volumes || []).some(
    (volume, monthIndex) =>
      Number(volume || 0) > draftRkasRealizedVolume(item, monthIndex),
  );
  return !hasRemainder;
}

function draftRkasRealizedVolume(item, monthIndex) {
  return (
    Number(item?._base_item?.bku_realization_monthly_volumes?.[monthIndex]) ||
    0
  );
}

function updateDraftRkasVolume(itemIndex, monthIndex, value, input) {
  const item = draftRkasItems[itemIndex];
  if (!item || isDraftRkasFullyRealized(item)) return;
  const nextVolume = value === "" ? 0 : Number(value);
  if (nextVolume < draftRkasRealizedVolume(item, monthIndex)) {
    if (input) input.value = item.monthly_volumes[monthIndex] || "";
    showToast(
      "Warning!",
      "Volume Draft tidak boleh lebih kecil dari volume realisasi BKU pada bulan tersebut.",
    );
    return;
  }
  item.monthly_volumes[monthIndex] = value === "" ? "" : nextVolume;
  item.has_bku_remainder = (item.monthly_volumes || []).some(
    (monthVolume, index) =>
      Number(monthVolume || 0) > draftRkasRealizedVolume(item, index),
  );
  draftRkasDirty = true;
  updateDraftRkasTotals(itemIndex);
  refreshDraftRkasChangeHighlight(itemIndex);
  if (isDraftRkasFullyRealized(item)) {
    const row = document.querySelector(
      `[data-draft-rkas-row="${itemIndex}"]`,
    );
    row
      ?.querySelectorAll(
        ".draft-rkas-explanation, .draft-rkas-custom-name, .draft-rkas-volume, .draft-rkas-price",
      )
      .forEach((control) => {
        control.readOnly = true;
        control.setAttribute("aria-readonly", "true");
      });
    row?.querySelector(".draft-rkas-bku-remainder")?.remove();
  }
}

function formatDraftRkasUnitPrice(value) {
  if (value === null || value === undefined || value === "") return "";
  const price = Number(value);
  if (!Number.isFinite(price)) return "";
  return new Intl.NumberFormat("id-ID", {
    maximumFractionDigits: 0,
  }).format(Math.round(price));
}

function updateDraftRkasUnitPrice(itemIndex, input) {
  const item = draftRkasItems[itemIndex];
  if (!item || isDraftRkasFullyRealized(item)) return;
  const inputElement =
    input && typeof input === "object" && "value" in input ? input : null;
  const rawValue = inputElement ? inputElement.value : String(input ?? "");
  const caretIndex = inputElement?.selectionStart ?? rawValue.length;
  const digitsBeforeCaret = rawValue
    .slice(0, caretIndex)
    .replace(/\D/g, "").length;
  const digits = rawValue.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  const formatted = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  item.unit_price = digits === "" ? null : Number(digits);
  if (inputElement) {
    inputElement.value = formatted;
    let nextCaret = 0;
    let seenDigits = 0;
    while (nextCaret < formatted.length && seenDigits < digitsBeforeCaret) {
      if (/\d/.test(formatted[nextCaret])) seenDigits += 1;
      nextCaret += 1;
    }
    inputElement.setSelectionRange(nextCaret, nextCaret);
  }
  draftRkasDirty = true;
  updateDraftRkasPriceValidation(itemIndex);
  updateDraftRkasTotals(itemIndex);
  refreshDraftRkasChangeHighlight(itemIndex);
}

function draftRkasPriceError(item) {
  const lowest = Number(item.harga_terendah) || 0;
  const highest = Number(item.harga_tertinggi) || 0;
  if (
    item.unit_price === null ||
    item.unit_price === undefined ||
    item.unit_price === ""
  ) {
    return "";
  }
  const price = Number(item.unit_price);
  if (!Number.isFinite(price) || price < 0) {
    return "Harga satuan harus berupa angka nol atau lebih.";
  }
  const base = item._base_item || findDraftRkasBaseItem(item);
  if (
    base &&
    normalizeDraftRkasNumber(price) ===
      normalizeDraftRkasNumber(base.unit_price)
  ) {
    return "";
  }
  if (lowest > 0 && highest > 0 && lowest > highest) {
    return "Rentang harga referensi tidak valid.";
  }
  if (lowest > 0 && price < lowest) {
    return `Harga satuan di bawah minimal ${formatRupiah(lowest)}.`;
  }
  if (highest > 0 && price > highest) {
    return `Harga satuan melebihi maksimal ${formatRupiah(highest)}.`;
  }
  return "";
}

function updateDraftRkasPriceValidation(itemIndex) {
  const item = draftRkasItems[itemIndex];
  if (!item) return;
  const error = draftRkasPriceError(item);
  const input = document.getElementById(`draft-rkas-price-${itemIndex}`);
  const errorElement = document.getElementById(
    `draft-rkas-price-error-${itemIndex}`,
  );
  if (input) {
    input.classList.toggle("is-invalid", Boolean(error));
    input.setAttribute("aria-invalid", String(Boolean(error)));
  }
  if (errorElement) {
    errorElement.textContent = error;
    errorElement.hidden = !error;
  }
  updateDraftRkasSaveButton();
}

function updateDraftRkasText(itemIndex, field, value) {
  const item = draftRkasItems[itemIndex];
  if (!item || !["activity_name", "explanation"].includes(field)) {
    return;
  }
  if (
    (field === "activity_name" && item.has_bku_realization) ||
    (field === "explanation" && isDraftRkasFullyRealized(item))
  ) {
    return;
  }
  item[field] = value;
  draftRkasDirty = true;
  refreshDraftRkasChangeHighlight(itemIndex);
}

function updateDraftRkasCustomName(itemIndex, value) {
  const item = draftRkasItems[itemIndex];
  if (!item || item.has_bku_realization) return;
  item.nama_barang_custom = value;
  draftRkasDirty = true;
  refreshDraftRkasChangeHighlight(itemIndex);
}

function ensureDraftRkasActivityPicker() {
  let menu = document.getElementById("draft-rkas-activity-menu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "draft-rkas-activity-menu";
    menu.className = "draft-rkas-activity-menu";
    menu.hidden = true;
    document.body.appendChild(menu);
  }
  if (!draftRkasActivityPickerListenersBound) {
    document.addEventListener("pointerdown", (event) => {
      if (
        menu.contains(event.target) ||
        draftRkasActivityPickerTrigger?.contains(event.target)
      ) {
        return;
      }
      closeDraftRkasActivityPicker();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeDraftRkasActivityPicker();
    });
    document.addEventListener(
      "scroll",
      (event) => {
        if (!menu.contains(event.target)) closeDraftRkasActivityPicker();
      },
      true,
    );
    window.addEventListener("resize", closeDraftRkasActivityPicker);
    draftRkasActivityPickerListenersBound = true;
  }
  return menu;
}

function renderDraftRkasActivityPickerOptions(searchText = "") {
  const menu = document.getElementById("draft-rkas-activity-menu");
  if (!menu) return;
  const item = draftRkasItems[draftRkasActivityPickerIndex];
  const currentName = String(item?.activity_name || "");
  const activities = draftRkasActivities.filter((activity) =>
    matchesDraftRkasSearch(searchText, [
      activity.kode_kegiatan,
      activity.nama_kegiatan,
    ]),
  );
  const currentIsMissing =
    currentName &&
    !draftRkasActivities.some(
      (activity) => activity.nama_kegiatan === currentName,
    ) &&
    matchesDraftRkasSearch(searchText, [currentName]);
  const options = activities
    .map(
      (activity) => `
        <button type="button" class="draft-rkas-activity-option"
          role="option"
          aria-selected="${activity.nama_kegiatan === currentName}"
          data-activity-code="${escapeSpjFormValue(activity.kode_kegiatan || "")}"
          data-activity-name="${escapeSpjFormValue(activity.nama_kegiatan)}"
          onclick="selectDraftRkasActivityFromElement(this)">
          ${activity.kode_kegiatan ? `<span class="draft-rkas-activity-code">${escapeSpjFormValue(activity.kode_kegiatan)}</span>` : ""}
          <span>${escapeSpjFormValue(activity.nama_kegiatan)}</span>
        </button>`,
    )
    .join("");
  const missingOption = currentIsMissing
    ? `<button type="button" class="draft-rkas-activity-option"
        role="option" aria-selected="true"
        data-activity-code="${escapeSpjFormValue(draftRkasActivityCode(item || {}))}"
        data-activity-name="${escapeSpjFormValue(currentName)}"
        onclick="selectDraftRkasActivityFromElement(this)">
        <span>${escapeSpjFormValue(currentName)}</span>
        <small>Tersimpan, tidak ada di referensi saat ini</small>
      </button>`
    : "";
  const result = options + missingOption;
  const resultsContainer = menu.querySelector(".draft-rkas-activity-results");
  if (resultsContainer) {
    resultsContainer.innerHTML =
      result ||
      `<div class="draft-rkas-activity-no-results">${draftRkasActivities.length ? "Tidak ada kegiatan yang cocok." : "Belum ada referensi kegiatan. Sinkronkan referensi kegiatan ARKAS terlebih dahulu."}</div>`;
  }
}

function filterDraftRkasActivityPicker(searchText) {
  draftRkasActivityPickerActiveIndex = -1;
  renderDraftRkasActivityPickerOptions(searchText);
}

function handleDraftRkasPickerKeydown(event, pickerType) {
  const isActivityPicker = pickerType === "activity";
  const menu = document.getElementById(
    isActivityPicker ? "draft-rkas-activity-menu" : "draft-rkas-barang-menu",
  );
  if (!menu || menu.hidden) return;
  const optionSelector = isActivityPicker
    ? ".draft-rkas-activity-option"
    : ".draft-rkas-barang-option";
  const options = [...menu.querySelectorAll(optionSelector)];
  const activeIndex = isActivityPicker
    ? draftRkasActivityPickerActiveIndex
    : draftRkasBarangPickerActiveIndex;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!options.length) return;
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      activeIndex < 0
        ? direction > 0
          ? 0
          : options.length - 1
        : Math.max(0, Math.min(options.length - 1, activeIndex + direction));
    if (isActivityPicker) {
      draftRkasActivityPickerActiveIndex = nextIndex;
    } else {
      draftRkasBarangPickerActiveIndex = nextIndex;
    }
    options.forEach((option, index) => {
      option.dataset.keyboardActive = String(index === nextIndex);
    });
    options[nextIndex].scrollIntoView({ block: "nearest" });
    return;
  }

  if (event.key === "Enter") {
    event.preventDefault();
    const option = options[activeIndex] || options[0];
    option?.click();
  }
}

function openDraftRkasActivityPicker(itemIndex, trigger) {
  if (!draftRkasItems[itemIndex]) return;
  if (
    draftRkasActivityPickerIndex === itemIndex &&
    document.getElementById("draft-rkas-activity-menu") &&
    !document.getElementById("draft-rkas-activity-menu").hidden
  ) {
    closeDraftRkasActivityPicker();
    return;
  }

  const menu = ensureDraftRkasActivityPicker();
  draftRkasActivityPickerIndex = itemIndex;
  draftRkasActivityPickerActiveIndex = -1;
  draftRkasActivityPickerTrigger = trigger;
  const currentName = String(draftRkasItems[itemIndex].activity_name || "");
  menu.innerHTML = `
    <label class="draft-rkas-activity-search-label" for="draft-rkas-activity-search">Cari nama atau kode kegiatan</label>
    <input id="draft-rkas-activity-search" class="draft-rkas-activity-search"
      type="search" autocomplete="off" placeholder="Ketik untuk mencari..."
      onkeydown="handleDraftRkasPickerKeydown(event,'activity')"
      oninput="filterDraftRkasActivityPicker(this.value)">
    <div class="draft-rkas-activity-results" role="listbox"></div>`;
  menu.hidden = false;
  renderDraftRkasActivityPickerOptions("");

  const rect = trigger.getBoundingClientRect();
  const width = Math.min(440, window.innerWidth - 24);
  const estimatedHeight = Math.min(
    360,
    Math.max(180, draftRkasActivities.length * 52 + 78),
  );
  const left = Math.max(
    12,
    Math.min(rect.left, window.innerWidth - width - 12),
  );
  const belowTop = rect.bottom + 6;
  const top =
    belowTop + estimatedHeight <= window.innerHeight - 12
      ? belowTop
      : Math.max(12, rect.top - estimatedHeight - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.width = `${width}px`;
  trigger.setAttribute("aria-expanded", "true");
  const search = menu.querySelector("#draft-rkas-activity-search");
  if (search) {
    search.value = currentName;
    search.focus();
    search.select();
  }
}

function selectDraftRkasActivityFromElement(option) {
  selectDraftRkasActivity(
    draftRkasActivityPickerIndex,
    option.dataset.activityName || "",
    option.dataset.activityCode || "",
  );
}

function selectDraftRkasActivity(itemIndex, activityName, activityCode) {
  const item = draftRkasItems[itemIndex];
  if (!item || item.has_bku_realization) return;
  const trigger = draftRkasActivityPickerTrigger;
  item.activity_name = activityName;
  item.activity_code = activityCode;
  draftRkasDirty = true;
  closeDraftRkasActivityPicker();
  const activityLabel = trigger?.querySelector(".draft-rkas-activity-label");
  if (activityLabel) {
    activityLabel.textContent = activityName || "Pilih kegiatan";
  }
  const copyButton = trigger
    ?.closest(".draft-rkas-activity-cell")
    ?.querySelector(".draft-rkas-copy");
  if (copyButton) {
    copyButton.dataset.copyValue = activityName;
    copyButton.disabled = !activityName;
  }
}

function closeDraftRkasActivityPicker() {
  const menu = document.getElementById("draft-rkas-activity-menu");
  if (menu) menu.hidden = true;
  if (draftRkasActivityPickerTrigger) {
    draftRkasActivityPickerTrigger.setAttribute("aria-expanded", "false");
  }
  draftRkasActivityPickerIndex = -1;
  draftRkasActivityPickerTrigger = null;
  draftRkasActivityPickerActiveIndex = -1;
}

function draftRkasBarangScopePriority(reference) {
  return getDraftRkasBarangScopePriority(reference, draftRkasContext);
}

function ensureDraftRkasBarangPicker() {
  let menu = document.getElementById("draft-rkas-barang-menu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "draft-rkas-barang-menu";
    menu.className = "draft-rkas-barang-menu";
    menu.hidden = true;
    document.body.appendChild(menu);
  }
  if (!draftRkasBarangPickerListenersBound) {
    document.addEventListener("pointerdown", (event) => {
      if (
        menu.contains(event.target) ||
        draftRkasBarangPickerTrigger?.contains(event.target)
      ) {
        return;
      }
      closeDraftRkasBarangPicker();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeDraftRkasBarangPicker();
    });
    document.addEventListener(
      "scroll",
      (event) => {
        if (!menu.contains(event.target)) closeDraftRkasBarangPicker();
      },
      true,
    );
    window.addEventListener("resize", closeDraftRkasBarangPicker);
    draftRkasBarangPickerListenersBound = true;
  }
  return menu;
}

function renderDraftRkasBarangPickerOptions(searchText = "") {
  const menu = document.getElementById("draft-rkas-barang-menu");
  if (!menu) return;
  const query = String(searchText || "").trim();
  const resultsContainer = menu.querySelector(".draft-rkas-barang-results");
  if (!resultsContainer) return;
  if (!query) {
    resultsContainer.innerHTML =
      '<div class="draft-rkas-barang-no-results">Ketik nama, kode rekening, atau ID barang untuk mencari.</div>';
    return;
  }
  const currentItem = draftRkasItems[draftRkasBarangPickerIndex];
  const getSearchValues = (reference) => [
    reference.nama_barang,
    reference.kode_rekening,
    reference.id_barang,
    reference.satuan,
  ];
  const matches = draftRkasSortedBarangReferences()
    .filter((reference) =>
      matchesDraftRkasSearch(query, getSearchValues(reference)),
    )
    .sort((left, right) => {
      const searchPriority =
        getDraftRkasSearchPriority(query, getSearchValues(left)) -
        getDraftRkasSearchPriority(query, getSearchValues(right));
      if (searchPriority) return searchPriority;
      const leftPriority = draftRkasBarangScopePriority(left);
      const rightPriority = draftRkasBarangScopePriority(right);
      for (let index = 0; index < leftPriority.length; index += 1) {
        if (leftPriority[index] !== rightPriority[index]) {
          return leftPriority[index] - rightPriority[index];
        }
      }
      return String(left.nama_barang || "").localeCompare(
        String(right.nama_barang || ""),
        "id",
      );
    });
  const visibleMatches = matches.slice(0, 100);
  const options = visibleMatches
    .map((reference) => {
      const lowest =
        reference.harga_terendah == null
          ? "-"
          : formatRupiah(reference.harga_terendah);
      const highest =
        reference.harga_tertinggi == null
          ? "-"
          : formatRupiah(reference.harga_tertinggi);
      const sameReference =
        Number(currentItem?.master_barang_arkas_id) === Number(reference.id);
      const scopeLabel = `${reference.fiscal_year} • ${reference.source_fund_name || "Sumber dana"}`;
      return `
        <button type="button" class="draft-rkas-barang-option"
          role="option" aria-selected="${sameReference}"
          data-reference-id="${Number(reference.id)}"
          onclick="selectDraftRkasBarangFromElement(this)">
          <span class="draft-rkas-barang-option-name">${escapeSpjFormValue(reference.nama_barang)}</span>
          <span class="draft-rkas-barang-option-prices">
            <span>Terendah: ${escapeSpjFormValue(lowest)}</span>
            <span>Tertinggi: ${escapeSpjFormValue(highest)}</span>
          </span>
          <small>${escapeSpjFormValue(scopeLabel)} · ${escapeSpjFormValue(reference.satuan || "-")}</small>
        </button>`;
    })
    .join("");
  resultsContainer.innerHTML = options
    ? `${options}${matches.length > visibleMatches.length ? `<div class="draft-rkas-barang-result-count">Menampilkan 100 dari ${matches.length.toLocaleString("id-ID")} hasil.</div>` : ""}`
    : '<div class="draft-rkas-barang-no-results">Tidak ada referensi barang yang cocok.</div>';
}

function filterDraftRkasBarangPicker(searchText) {
  draftRkasBarangPickerActiveIndex = -1;
  renderDraftRkasBarangPickerOptions(searchText);
}

function openDraftRkasBarangPicker(itemIndex, trigger) {
  if (!draftRkasItems[itemIndex]) return;
  closeDraftRkasActivityPicker();
  const menu = ensureDraftRkasBarangPicker();
  draftRkasBarangPickerIndex = itemIndex;
  draftRkasBarangPickerActiveIndex = -1;
  draftRkasBarangPickerTrigger = trigger;
  menu.innerHTML = `
    <label class="draft-rkas-barang-search-label" for="draft-rkas-barang-search">Cari referensi barang</label>
    <input id="draft-rkas-barang-search" class="draft-rkas-barang-search"
      type="search" autocomplete="off" placeholder="Ketik nama atau kode barang..."
      onkeydown="handleDraftRkasPickerKeydown(event,'barang')"
      oninput="filterDraftRkasBarangPicker(this.value)">
    <div class="draft-rkas-barang-results" role="listbox"></div>`;
  menu.hidden = false;
  renderDraftRkasBarangPickerOptions(
    menu.querySelector("#draft-rkas-barang-search")?.value || "",
  );

  const rect = trigger.getBoundingClientRect();
  const width = Math.min(560, window.innerWidth - 24);
  const estimatedHeight = Math.min(
    400,
    Math.max(220, Math.min(masterBarangArkas.length, 6) * 74 + 80),
  );
  const left = Math.max(
    12,
    Math.min(rect.left, window.innerWidth - width - 12),
  );
  const belowTop = rect.bottom + 6;
  const top =
    belowTop + estimatedHeight <= window.innerHeight - 12
      ? belowTop
      : Math.max(12, rect.top - estimatedHeight - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.width = `${width}px`;
  trigger.setAttribute("aria-expanded", "true");
  menu.querySelector("#draft-rkas-barang-search")?.focus();
}

function selectDraftRkasBarangFromElement(option) {
  const itemIndex = draftRkasBarangPickerIndex;
  const item = draftRkasItems[itemIndex];
  const reference = draftRkasSortedBarangReferences().find(
    (candidate) => Number(candidate.id) === Number(option.dataset.referenceId),
  );
  if (!item || item.has_bku_realization || !reference) return;
  if (Number(item.master_barang_arkas_id) === Number(reference.id)) {
    closeDraftRkasBarangPicker();
    return;
  }
  const candidate = {
    ...item,
    master_barang_arkas_id: reference.id,
    source_item_id: null,
    _base_item: null,
    id_barang: reference.id_barang || "",
    kode_rekening: reference.kode_rekening || "",
    nama_barang: reference.nama_barang || "",
    nama_barang_custom: "",
    satuan: reference.satuan || "",
    harga_terendah: reference.harga_terendah,
    harga_tertinggi: reference.harga_tertinggi,
  };
  if (isDraftRkasDuplicate(candidate, itemIndex)) {
    showToast(
      "Warning!",
      "Baris Draft RKAS dengan nama kegiatan, barang, satuan, dan harga satuan yang sama sudah ada.",
    );
    return;
  }
  Object.assign(item, candidate);
  const sourceBase = findDraftRkasBaseItem(item);
  if (sourceBase) {
    item._base_item = sourceBase;
    item.source_item_id = sourceBase.item_id;
    item.source_snapshot =
      item.source_snapshot ||
      draftRkasSourceIdentity(
        sourceBase,
        reference.nama_barang ||
          sourceBase.source_description,
        reference.id,
      );
  }
  delete item.is_new;
  draftRkasDirty = true;
  closeDraftRkasBarangPicker();
  const row = document.querySelector(`[data-draft-rkas-row="${itemIndex}"]`);
  if (!row) return;
  row.cells[2].innerHTML = draftRkasAccountCell(item);
  row.cells[3].innerHTML = draftRkasItemCell(item, itemIndex);
  row.cells[16].textContent = item.satuan;
  const itemName = draftRkasArkasName(item);
  const explanation = row.querySelector(".draft-rkas-explanation");
  if (explanation) {
    explanation.value = item.explanation || "";
    explanation.setAttribute("aria-label", `Penjelasan kegiatan ${itemName}`);
  }
  row.querySelectorAll(".draft-rkas-volume").forEach((input, monthIndex) => {
    input.setAttribute(
      "aria-label",
      `Volume ${DRAFT_RKAS_MONTHS[monthIndex]} ${itemName}`,
    );
  });
  const priceInput = row.querySelector(".draft-rkas-price");
  if (priceInput) {
    priceInput.setAttribute("aria-label", `Harga satuan ${itemName}`);
  }
  const priceHint = row.querySelector(
    ".draft-rkas-price-cell small:not(.draft-rkas-price-error)",
  );
  if (priceHint) priceHint.textContent = draftRkasPriceHint(item);
  updateDraftRkasPriceValidation(itemIndex);
  applyDraftRkasSearch();
  updateDraftRkasTotals(itemIndex);
  refreshDraftRkasChangeHighlight(itemIndex);
}

function closeDraftRkasBarangPicker() {
  const menu = document.getElementById("draft-rkas-barang-menu");
  if (menu) menu.hidden = true;
  if (draftRkasBarangPickerTrigger) {
    draftRkasBarangPickerTrigger.setAttribute("aria-expanded", "false");
  }
  draftRkasBarangPickerIndex = -1;
  draftRkasBarangPickerTrigger = null;
  draftRkasBarangPickerActiveIndex = -1;
}

function isDraftRkasRemovedItem(item) {
  return (
    Boolean(item?._removed || item?.is_removed) ||
    getDraftRkasChangeStatus(item).type === "removed"
  );
}

function activeDraftRkasItems() {
  return filterActiveDraftRkasItems(
    draftRkasItems,
    isDraftRkasRemovedItem,
  );
}

function isDraftRkasDuplicate(candidate, excludedIndex = -1) {
  return hasDraftRkasDuplicate(
    draftRkasItems.filter((_, index) => index !== excludedIndex),
    candidate,
    isDraftRkasRemovedItem,
  );
}

function duplicateDraftRkasItem(itemIndex) {
  const source = draftRkasItems[itemIndex];
  if (!source || source.has_bku_realization) return;
  if (!draftRkasContext) {
    showToast("Warning!", "Pilih konteks RKAS sebelum menduplikasi baris.");
    return;
  }
  const row = document.querySelector(`[data-draft-rkas-row="${itemIndex}"]`);
  if (!row) return;

  closeDraftRkasActivityPicker();
  closeDraftRkasBarangPicker();
  closeDraftRkasSuggestionPopover();
  const duplicate = {
    is_new: true,
    master_barang_arkas_id: null,
    activity_code: draftRkasActivityCode(source),
    activity_name: source.activity_name || "",
    explanation: source.explanation || "",
    id_barang: "",
    kode_rekening: "",
    nama_barang: "",
    nama_barang_custom: "",
    satuan: "",
    harga_terendah: null,
    harga_tertinggi: null,
    monthly_volumes: Array(12).fill(0),
    unit_price: null,
  };
  draftRkasItems.splice(itemIndex + 1, 0, duplicate);
  draftRkasDirty = true;
  renderDraftRkas();

  const duplicateRow = document.querySelector(
    `[data-draft-rkas-row="${itemIndex + 1}"] .draft-rkas-barang-input`,
  );
  duplicateRow?.scrollIntoView({ block: "nearest", inline: "nearest" });
  duplicateRow?.focus();
}

function removeDraftRkasItem(itemIndex) {
  if (
    !draftRkasItems[itemIndex] ||
    draftRkasItems[itemIndex].has_bku_realization
  ) {
    return;
  }
  closeDraftRkasActivityPicker();
  closeDraftRkasBarangPicker();
  closeDraftRkasSuggestionPopover();
  const row = document.querySelector(`[data-draft-rkas-row="${itemIndex}"]`);
  if (!row) return;
  const item = draftRkasItems[itemIndex];
  const base = item._base_item || findDraftRkasBaseItem(item);
  if (base) {
    const reference = findDraftRkasReferenceForBaseItem(base);
    item._removed = true;
    item._base_item = base;
    item.source_item_id = base.item_id;
    item.master_barang_arkas_id = reference?.id ?? item.master_barang_arkas_id;
    item.id_barang = reference?.id_barang || item.id_barang;
    item.activity_code = base.activity_code;
    item.activity_name = base.activity_name;
    item.kode_rekening = base.account_code;
    item.nama_barang = reference?.nama_barang || item.nama_barang;
    item.nama_barang_custom = "";
    item.satuan = base.unit;
    item.unit_price = base.unit_price;
    item.monthly_volumes = Array(12).fill(0);
  } else {
    draftRkasItems.splice(itemIndex, 1);
  }
  draftRkasDirty = true;
  renderDraftRkas();
  const focusRow =
    document.querySelector(
      `[data-draft-rkas-row="${Math.min(itemIndex, draftRkasItems.length - 1)}"]`,
    ) || document.querySelector(".draft-rkas-add-row");
  const focusTarget =
    focusRow?.querySelector(
      ".draft-rkas-activity-input, .draft-rkas-barang-input, button",
    ) || focusRow;
  focusTarget?.focus();
}

function searchDraftRkas() {
  const searchInput = document.getElementById("globalSearchInput");
  draftRkasSearchQuery = String(searchInput?.value || "")
    .trim()
    .toLocaleLowerCase();
  applyDraftRkasSearch();
}

function applyDraftRkasSearch() {
  const container = document.getElementById("draft-rkas-list");
  if (!container) return;
  const rows = container.querySelectorAll("[data-draft-rkas-row]");
  const filters = getDraftRkasFilters();
  const matchingFilterRows = new Set(
    filterDraftRkasItems(
      draftRkasItems,
      filters,
      draftRkasLineAmount,
    ).map(({ index }) => index),
  );
  const hasActiveFilters = Object.keys(filters).length > 0;
  let visibleRows = 0;
  rows.forEach((row) => {
    const itemIndex = Number(row.dataset.draftRkasRow);
    const item = draftRkasItems[itemIndex];
    const searchableText = item ? draftRkasSearchText(item) : "";
    const matches =
      !draftRkasSearchQuery || searchableText.includes(draftRkasSearchQuery);
    const matchesFilters = !hasActiveFilters || matchingFilterRows.has(itemIndex);
    row.hidden =
      !matchesFilters || (!item?.is_new && !matches);
    if (!row.hidden) visibleRows += 1;
  });
  const noResults = document.getElementById("draft-rkas-no-search-results");
  if (noResults) {
    noResults.hidden =
      (!draftRkasSearchQuery && !hasActiveFilters) ||
      rows.length === 0 ||
      visibleRows > 0;
  }
}

function draftRkasPriceHint(item) {
  const lowest = Number(item.harga_terendah) || 0;
  const highest = Number(item.harga_tertinggi) || 0;
  if (!lowest && !highest) return "Bebas";
  if (lowest && highest) {
    return `Rentang ${formatRupiah(lowest)}–${formatRupiah(highest)}`;
  }
  return lowest
    ? `Minimal ${formatRupiah(lowest)}`
    : `Maksimal ${formatRupiah(highest)}`;
}

function draftRkasCopyButton(value, label, showWhenEmpty = false) {
  return value || showWhenEmpty
    ? `<button type="button" class="draft-rkas-copy"
        data-copy-value="${escapeSpjFormValue(value)}"
        aria-label="Salin ${escapeSpjFormValue(label)}"
        title="Salin ${escapeSpjFormValue(label)}"
        ${value ? "" : "disabled"}
        onclick="copyMasterBarangValue(this)">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="8" y="8" width="12" height="12" rx="2"></rect>
          <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"></path>
        </svg>
      </button>`
    : "";
}

function draftRkasAccountCell(item) {
  return `<div class="draft-rkas-copy-cell">
    <span>${escapeSpjFormValue(item.kode_rekening || "")}</span>
    ${draftRkasCopyButton(item.kode_rekening || "", "kode rekening")}
  </div>`;
}

function draftRkasSuggestionList() {
  let suggestions = document.getElementById("draft-rkas-suggestion-popover");
  if (!suggestions) {
    suggestions = document.createElement("div");
    suggestions.id = "draft-rkas-suggestion-popover";
    suggestions.className = "draft-rkas-suggestions";
    suggestions.setAttribute("role", "listbox");
    suggestions.hidden = true;
    document.body.appendChild(suggestions);
  }
  return suggestions;
}

function closeDraftRkasSuggestionPopover() {
  const suggestions = document.getElementById("draft-rkas-suggestion-popover");
  if (suggestions) suggestions.hidden = true;
  if (draftRkasActiveSuggestionInput) {
    draftRkasActiveSuggestionInput.setAttribute("aria-expanded", "false");
  }
  draftRkasActiveSuggestionInput = null;
}

function hideDraftRkasSuggestions(input) {
  setTimeout(() => {
    if (document.activeElement !== input) {
      if (draftRkasActiveSuggestionInput === input) {
        closeDraftRkasSuggestionPopover();
      }
    }
  }, 0);
}

function renderDraftRkasSuggestions(input, kind) {
  if (!input) return;
  const suggestions = draftRkasSuggestionList();
  draftRkasActiveSuggestionInput = input;
  input.setAttribute("aria-expanded", "true");
  const itemIndex = Number(input.dataset.itemIndex);
  const query = String(input.value || "")
    .trim()
    .toLocaleLowerCase();
  const options = [];
  if (kind === "activity") {
    draftRkasActivities
      .filter(
        (activity) =>
          String(activity.nama_kegiatan || "")
            .toLocaleLowerCase()
            .includes(query) ||
          String(activity.kode_kegiatan || "")
            .toLocaleLowerCase()
            .includes(query),
      )
      .slice(0, 20)
      .forEach((activity) => {
        options.push(`<button type="button" class="draft-rkas-suggestion" role="option"
          data-suggestion-kind="activity" data-value="${escapeSpjFormValue(activity.nama_kegiatan || "")}"
          data-code="${escapeSpjFormValue(activity.kode_kegiatan || "")}"
          onmousedown="event.preventDefault()" onclick="selectDraftRkasSuggestion(this)">
          <span class="draft-rkas-suggestion-name">${escapeSpjFormValue(activity.nama_kegiatan || "")}</span>
          <small>${escapeSpjFormValue(activity.kode_kegiatan || "")}</small>
        </button>`);
      });
  } else if (kind === "barang") {
    draftRkasSortedBarangReferences()
      .filter((reference) => reference.nama_barang)
      .filter((reference) =>
        [
          reference.nama_barang,
          reference.kode_rekening,
          reference.id_barang,
        ].some((value) =>
          String(value || "")
            .toLocaleLowerCase()
            .includes(query),
        ),
      )
      .slice(0, 20)
      .forEach((reference) => {
        options.push(`<button type="button" class="draft-rkas-suggestion" role="option"
          data-suggestion-kind="barang" data-value="${escapeSpjFormValue(reference.nama_barang || "")}"
          data-reference-id="${escapeSpjFormValue(reference.id)}"
          onmousedown="event.preventDefault()" onclick="selectDraftRkasSuggestion(this)">
          <span class="draft-rkas-suggestion-name">${escapeSpjFormValue(reference.nama_barang || "")}</span>
          <small>Terendah: ${reference.harga_terendah == null ? "-" : formatRupiah(reference.harga_terendah)} &nbsp;·&nbsp; Tertinggi: ${reference.harga_tertinggi == null ? "-" : formatRupiah(reference.harga_tertinggi)}</small>
          <small>${escapeSpjFormValue([reference.fiscal_year, reference.source_fund_name, reference.satuan].filter(Boolean).join(" · "))}</small>
        </button>`);
      });
  } else if (kind === "unit") {
    const item = draftRkasItems[itemIndex];
    draftRkasUnitValues(item || { satuan: "" })
      .filter((unit) => unit.toLocaleLowerCase().includes(query))
      .slice(0, 20)
      .forEach((unit) => {
        options.push(`<button type="button" class="draft-rkas-suggestion" role="option"
          data-suggestion-kind="unit" data-value="${escapeSpjFormValue(unit)}"
          onmousedown="event.preventDefault()" onclick="selectDraftRkasSuggestion(this)">
          <span class="draft-rkas-suggestion-name">${escapeSpjFormValue(unit)}</span>
        </button>`);
      });
  }
  suggestions.innerHTML = options.length
    ? `<div class="draft-rkas-suggestions-heading">Pilih ${kind === "activity" ? "kegiatan" : kind === "barang" ? "barang" : "satuan"}</div>${options.join("")}`
    : '<div class="draft-rkas-suggestions-empty">Tidak ada saran yang cocok.</div>';
  suggestions.dataset.activeIndex = "-1";
  suggestions.hidden = false;
  const inputRect = input.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const width = Math.min(inputRect.width, viewportWidth - 16);
  const left = Math.max(8, Math.min(inputRect.left, viewportWidth - width - 8));
  const spaceAbove = inputRect.top - 8;
  const spaceBelow = window.innerHeight - inputRect.bottom - 8;
  const listHeight = Math.min(suggestions.scrollHeight, 220);
  const placement =
    spaceBelow < listHeight && spaceAbove > spaceBelow ? "above" : "below";
  const availableSpace = placement === "above" ? spaceAbove : spaceBelow;
  suggestions.style.left = `${left}px`;
  suggestions.style.width = `${width}px`;
  suggestions.style.maxHeight = `${Math.max(
    100,
    Math.min(220, availableSpace || 220),
  )}px`;
  suggestions.style.top =
    placement === "below" ? `${inputRect.bottom}px` : "auto";
  suggestions.style.bottom =
    placement === "above" ? `${window.innerHeight - inputRect.top}px` : "auto";
}

function populateDraftRkasActivityOptions(input) {
  renderDraftRkasSuggestions(input, "activity");
}

function handleDraftRkasSuggestionKeydown(event, input) {
  const suggestions = draftRkasSuggestionList();
  if (draftRkasActiveSuggestionInput !== input || suggestions.hidden) {
    return;
  }
  const options = [...suggestions.querySelectorAll(".draft-rkas-suggestion")];
  if (event.key === "Escape") {
    closeDraftRkasSuggestionPopover();
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!options.length) return;
    event.preventDefault();
    const current = Number(suggestions.dataset.activeIndex || -1);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next = Math.max(0, Math.min(options.length - 1, current + delta));
    suggestions.dataset.activeIndex = String(next);
    options.forEach((option, index) => {
      option.toggleAttribute("data-active", index === next);
    });
    options[next].scrollIntoView({ block: "nearest" });
    return;
  }
  if (event.key === "Enter") {
    const activeOption = options[Number(suggestions.dataset.activeIndex)];
    if (activeOption) {
      event.preventDefault();
      selectDraftRkasSuggestion(activeOption);
    }
  }
}

function selectDraftRkasSuggestion(option) {
  const input = draftRkasActiveSuggestionInput;
  if (!input) return;
  const kind = option.dataset.suggestionKind;
  const itemIndex = Number(input.dataset.itemIndex);
  input.value = option.dataset.value || "";
  closeDraftRkasSuggestionPopover();
  if (kind === "activity") {
    updateDraftRkasActivityInput(itemIndex, input, option.dataset.code);
  } else if (kind === "barang") {
    selectDraftRkasBarangFromInput(
      itemIndex,
      input,
      option.dataset.referenceId,
    );
  } else if (kind === "unit") {
    updateDraftRkasUnit(itemIndex, input);
  }
}

function closeDraftRkasSuggestionPopoverOnScroll(event) {
  if (event.target?.id === "draft-rkas-suggestion-popover") return;
  closeDraftRkasSuggestionPopover();
}

document.addEventListener(
  "scroll",
  closeDraftRkasSuggestionPopoverOnScroll,
  true,
);
window.addEventListener("resize", closeDraftRkasSuggestionPopover);

function updateDraftRkasActivityInput(itemIndex, input, activityCode = "") {
  const item = draftRkasItems[itemIndex];
  if (!item || item.has_bku_realization || !input) return;
  const value = String(input.value || "").trim();
  const matchingActivities = draftRkasActivities.filter(
    (activity) => activity.nama_kegiatan === value,
  );
  const activity =
    matchingActivities.find(
      (candidate) => activityCode && candidate.kode_kegiatan === activityCode,
    ) ||
    matchingActivities.find(
      (candidate) => candidate.kode_kegiatan === draftRkasActivityCode(item),
    ) ||
    matchingActivities[0];
  if (value && !activity) {
    showToast("Warning!", "Pilih nama kegiatan dari daftar referensi.");
    input.value = item.activity_name || "";
    return;
  }
  const candidate = {
    ...item,
    activity_name: activity?.nama_kegiatan || "",
    activity_code: activity?.kode_kegiatan || "",
  };
  if (
    item.master_barang_arkas_id != null &&
    isDraftRkasDuplicate(candidate, itemIndex)
  ) {
    showToast(
      "Warning!",
      "Baris Draft RKAS dengan nama kegiatan, barang, satuan, dan harga satuan yang sama sudah ada.",
    );
    input.value = item.activity_name || "";
    return;
  }
  item.activity_name = activity?.nama_kegiatan || "";
  item.activity_code = activity?.kode_kegiatan || "";
  input.value = item.activity_name;
  draftRkasDirty = true;
  refreshDraftRkasChangeHighlight(itemIndex);
  const row = document.querySelector(`[data-draft-rkas-row="${itemIndex}"]`);
  const copyButton = row?.querySelector(
    ".draft-rkas-activity-cell .draft-rkas-copy",
  );
  if (copyButton) {
    copyButton.dataset.copyValue = item.activity_name;
    copyButton.disabled = !item.activity_name;
  }
}

function draftRkasSortedBarangReferences() {
  if (!draftRkasSortedBarangCache) {
    draftRkasSortedBarangCache = sortDraftRkasBarangReferences(
      filterDraftRkasReferencesForContext(
        masterBarangArkas,
        draftRkasContext,
      ),
      draftRkasContext,
    );
  }
  return draftRkasSortedBarangCache;
}

function populateDraftRkasBarangOptions(input) {
  renderDraftRkasSuggestions(input, "barang");
}

function selectDraftRkasBarangFromInput(itemIndex, input, referenceId = "") {
  const item = draftRkasItems[itemIndex];
  if (!item || item.has_bku_realization || !input) return;
  const itemName = String(input.value || "").trim();
  const references = draftRkasSortedBarangReferences();
  const normalizedName = normalizeDraftRkasCompareValue(itemName);
  const matchingReferences = references.filter(
    (candidate) =>
      normalizeDraftRkasCompareValue(candidate.nama_barang) === normalizedName,
  );
  const reference = referenceId
    ? references.find(
        (candidate) => String(candidate.id) === String(referenceId),
      )
    : matchingReferences.find(
        (candidate) =>
          Number(candidate.id) === Number(item.master_barang_arkas_id),
      ) || matchingReferences[0];
  if (!reference) {
    const arkasName = draftRkasArkasName(item);
    if (
      !itemName ||
      normalizeDraftRkasCompareValue(itemName) ===
        normalizeDraftRkasCompareValue(arkasName)
    ) {
      input.value = arkasName;
      return;
    }
    item.nama_barang_custom = itemName;
    draftRkasDirty = true;
    input.value = arkasName;
    const customNameInput = document.querySelector(
      `[data-draft-rkas-row="${itemIndex}"] .draft-rkas-custom-name`,
    );
    if (customNameInput) customNameInput.value = itemName;
    showToast(
      "Info!",
      "Nama tidak ada di referensi; perubahan disimpan sebagai nama kustom.",
    );
    refreshDraftRkasChangeHighlight(itemIndex);
    return;
  }
  if (Number(item.master_barang_arkas_id) === Number(reference.id)) {
    input.value = draftRkasArkasName(item);
    return;
  }
  const candidate = {
    ...item,
    master_barang_arkas_id: reference.id,
    source_item_id: null,
    _base_item: null,
    id_barang: reference.id_barang || "",
    kode_rekening: reference.kode_rekening || "",
    nama_barang: reference.nama_barang || "",
    nama_barang_custom: "",
    satuan: reference.satuan || "",
    harga_terendah: reference.harga_terendah,
    harga_tertinggi: reference.harga_tertinggi,
  };
  if (isDraftRkasDuplicate(candidate, itemIndex)) {
    showToast(
      "Warning!",
      "Baris Draft RKAS dengan nama kegiatan, barang, satuan, dan harga satuan yang sama sudah ada.",
    );
    const itemInput = document.querySelector(
      `[data-draft-rkas-row="${itemIndex}"] .draft-rkas-barang-input`,
    );
    if (itemInput) itemInput.value = draftRkasArkasName(item);
    return;
  }

  Object.assign(item, candidate);
  const sourceBase = findDraftRkasBaseItem(item);
  if (sourceBase) {
    item._base_item = sourceBase;
    item.source_item_id = sourceBase.item_id;
    item.source_snapshot =
      item.source_snapshot ||
      draftRkasSourceIdentity(
        sourceBase,
        reference.nama_barang ||
          sourceBase.source_description,
        reference.id,
      );
  }
  delete item.is_new;
  draftRkasDirty = true;
  const row = document.querySelector(`[data-draft-rkas-row="${itemIndex}"]`);
  if (!row) return;
  row.cells[2].innerHTML = draftRkasAccountCell(item);
  row.cells[3].innerHTML = draftRkasItemCell(item, itemIndex);
  row.cells[16].innerHTML = draftRkasUnitCell(item, itemIndex);
  const itemInput = row.querySelector(".draft-rkas-barang-input");
  if (itemInput) {
    itemInput.value = draftRkasArkasName(item);
    itemInput.focus();
    closeDraftRkasSuggestionPopover();
  }
  const unitInput = row.querySelector(".draft-rkas-unit-input");
  if (unitInput) unitInput.value = item.satuan;
  const explanation = row.querySelector(".draft-rkas-explanation");
  if (explanation) {
    explanation.value = item.explanation || "";
    explanation.setAttribute("aria-label", `Penjelasan kegiatan ${itemName}`);
  }
  row.querySelectorAll(".draft-rkas-volume").forEach((input, monthIndex) => {
    input.setAttribute(
      "aria-label",
      `Volume ${DRAFT_RKAS_MONTHS[monthIndex]} ${itemName}`,
    );
  });
  const priceInput = row.querySelector(".draft-rkas-price");
  if (priceInput) {
    priceInput.setAttribute("aria-label", `Harga satuan ${itemName}`);
  }
  const priceHint = row.querySelector(
    ".draft-rkas-price-cell small:not(.draft-rkas-price-error)",
  );
  if (priceHint) priceHint.textContent = draftRkasPriceHint(item);
  updateDraftRkasPriceValidation(itemIndex);
  applyDraftRkasSearch();
  updateDraftRkasTotals(itemIndex);
  refreshDraftRkasChangeHighlight(itemIndex);
}

function draftRkasUnitValues(item) {
  const values = [
    ...new Set(
      masterBarangArkas
        .map((reference) => String(reference.satuan || "").trim())
        .filter(Boolean),
    ),
  ];
  const currentUnit = String(item.satuan || "").trim();
  if (currentUnit && !values.includes(currentUnit)) values.unshift(currentUnit);
  return values.sort((left, right) => left.localeCompare(right, "id"));
}

function populateDraftRkasUnitOptions(input) {
  renderDraftRkasSuggestions(input, "unit");
}

function draftRkasUnitCell(item, itemIndex) {
  if (item.has_bku_realization) {
    return `<span class="draft-rkas-readonly-value">${escapeSpjFormValue(item.satuan || "")}</span>`;
  }
  return `<div class="draft-rkas-unit-cell">
    <input class="draft-rkas-dropdown draft-rkas-suggestion-input draft-rkas-unit-input"
      data-item-index="${itemIndex}" autocomplete="off"
      aria-controls="draft-rkas-suggestion-popover" aria-expanded="false"
      aria-autocomplete="list"
      aria-label="Pilih satuan ${escapeSpjFormValue(draftRkasArkasName(item))}"
      placeholder="Pilih atau ketik satuan"
      value="${escapeSpjFormValue(item.satuan || "")}"
      ${item.master_barang_arkas_id == null ? "disabled" : ""}
      onfocus="populateDraftRkasUnitOptions(this)"
      oninput="populateDraftRkasUnitOptions(this)"
      onblur="hideDraftRkasSuggestions(this)"
      onkeydown="handleDraftRkasSuggestionKeydown(event,this)"
      onchange="updateDraftRkasUnit(${itemIndex},this)">
    <span class="draft-rkas-dropdown-arrow" aria-hidden="true">⌄</span>
  </div>`;
}

function updateDraftRkasUnit(itemIndex, input) {
  const item = draftRkasItems[itemIndex];
  if (!item || item.has_bku_realization || !input) return;
  const unit = String(input.value || "").trim();
  if (!unit || !draftRkasUnitValues(item).includes(unit)) {
    if (unit) {
      showToast("Warning!", "Pilih satuan dari daftar referensi.");
    }
    input.value = item.satuan || "";
    return;
  }
  const candidate = { ...item, satuan: unit };
  if (
    item.master_barang_arkas_id &&
    isDraftRkasDuplicate(candidate, itemIndex)
  ) {
    showToast(
      "Warning!",
      "Baris Draft RKAS dengan nama kegiatan, barang, satuan, dan harga satuan yang sama sudah ada.",
    );
    input.value = item.satuan || "";
    return;
  }
  item.satuan = unit;
  input.value = unit;
  draftRkasDirty = true;
  refreshDraftRkasChangeHighlight(itemIndex);
}

function draftRkasItemCell(item, itemIndex) {
  const itemName = draftRkasArkasName(item);
  const customName = String(item.nama_barang_custom || "");
  const itemId = String(item.id_barang || "");
  const isBkuRealized = Boolean(item.has_bku_realization);
  const isFullyRealized = isDraftRkasFullyRealized(item);
  const itemRange = itemName && item.master_barang_arkas_id != null
    ? `<small class="draft-rkas-item-range">Terendah: ${item.harga_terendah == null ? "-" : formatRupiah(item.harga_terendah)}<br>Tertinggi: ${item.harga_tertinggi == null ? "-" : formatRupiah(item.harga_tertinggi)}</small>`
    : "";
  return `<div class="draft-rkas-item-cell">
    ${
      isBkuRealized
        ? `<span class="draft-rkas-readonly-value">${escapeSpjFormValue(itemName)}</span>`
        : `<div class="draft-rkas-dropdown-cell">
      <input class="draft-rkas-dropdown draft-rkas-suggestion-input draft-rkas-barang-input"
        data-item-index="${itemIndex}" autocomplete="off"
        aria-controls="draft-rkas-suggestion-popover" aria-expanded="false"
        aria-autocomplete="list"
        aria-label="${itemName ? `Pilih referensi ARKAS, saat ini ${escapeSpjFormValue(itemName)}` : "Cari dan pilih referensi barang ARKAS"}"
        placeholder="Pilih referensi barang ARKAS"
        value="${escapeSpjFormValue(itemName)}"
        onfocus="populateDraftRkasBarangOptions(this)"
        oninput="populateDraftRkasBarangOptions(this)"
        onblur="hideDraftRkasSuggestions(this)"
        onkeydown="handleDraftRkasSuggestionKeydown(event,this)"
        onchange="selectDraftRkasBarangFromInput(${itemIndex},this)">
      <span class="draft-rkas-dropdown-arrow" aria-hidden="true">⌄</span>
    </div>`
    }
    ${
      isBkuRealized
        ? customName
          ? `<span class="draft-rkas-readonly-value">${escapeSpjFormValue(customName)}</span>`
          : ""
        : `<input class="draft-rkas-control draft-rkas-custom-name" type="text"
      aria-label="Nama barang/jasa kustom"
      placeholder="Nama barang/jasa kustom (opsional)"
      value="${escapeSpjFormValue(customName)}"
      oninput="updateDraftRkasCustomName(${itemIndex},this.value)">`
    }
    ${itemRange}
    ${isBkuRealized ? `<small class="draft-rkas-bku-status">Terealisasi${item.bku_realization_details?.length ? ` (${item.bku_realization_details.length} transaksi)` : ""}</small>` : ""}
    ${item.has_bku_remainder ? '<small class="draft-rkas-bku-remainder">Sisa</small>' : ""}
    ${item._base_item?.bku_over_volume_months?.length ? `<small class="draft-rkas-bku-over-volume">Kelebihan volume: ${item._base_item.bku_over_volume_months.map((month) => DRAFT_RKAS_MONTHS[month - 1]).join(", ")}</small>` : ""}
    ${
      item.bku_realization_details?.length
        ? `<details class="draft-rkas-bku-details"><summary>Rincian BKU</summary><ul>${item.bku_realization_details.map((detail) => `<li>${escapeSpjFormValue(detail.no_bukti || "-")} · ${escapeSpjFormValue(detail.tanggal || "-")} · ${Number(detail.volume) || 0} ${escapeSpjFormValue(item.satuan || "")} × ${formatRupiah(detail.unit_price)} = ${formatRupiah(detail.amount)}${detail.allocations?.length ? ` (alokasi: ${detail.allocations.map((allocation) => `${DRAFT_RKAS_MONTHS[allocation.budget_month - 1]} ${Number(allocation.volume) || 0}`).join(", ")})` : ""}</li>`).join("")}</ul></details>`
        : ""
    }
    <div class="draft-rkas-item-copy">${draftRkasCopyButton(itemId, "ID barang")}</div>
  </div>`;
}

function draftRkasRowHtml(item, itemIndex) {
  const activityName = String(item.activity_name || "");
  const itemName = draftRkasArkasName(item);
  const isBkuRealized = Boolean(item.has_bku_realization);
  const isFullyRealized = isDraftRkasFullyRealized(item);
  const priceError = draftRkasPriceError(item);
  const changeStatus = getDraftRkasChangeStatus(item);
  const rowClass = [
    changeStatus.type === "removed"
      ? "is-draft-rkas-removed"
      : changeStatus.type === "new"
        ? "is-draft-rkas-new"
        : "",
    isBkuRealized ? "is-draft-rkas-bku-realized" : "",
    item.has_bku_remainder ? "is-draft-rkas-bku-remainder-row" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const activityClass = changeStatus.activity ? "is-draft-rkas-revised" : "";
  const accountClass = changeStatus.account ? "is-draft-rkas-revised" : "";
  const itemClass = changeStatus.item ? "is-draft-rkas-revised" : "";
  const unitClass = changeStatus.unit ? "is-draft-rkas-revised" : "";
  const priceClass = changeStatus.price ? "is-draft-rkas-revised" : "";
  const amountClass = changeStatus.amount ? "is-draft-rkas-revised" : "";
  return `
    <tr data-draft-rkas-row="${itemIndex}" class="${rowClass}">
      <td data-draft-rkas-column="0" class="${activityClass}">
        <div class="draft-rkas-activity-cell">
          ${
            isBkuRealized
              ? `<span class="draft-rkas-readonly-value">${escapeSpjFormValue(activityName)}</span>`
              : `<div class="draft-rkas-dropdown-cell">
            <input class="draft-rkas-dropdown draft-rkas-suggestion-input draft-rkas-activity-input"
              data-item-index="${itemIndex}" autocomplete="off"
              aria-controls="draft-rkas-suggestion-popover" aria-expanded="false"
              aria-autocomplete="list"
              aria-label="Pilih nama kegiatan untuk ${escapeSpjFormValue(itemName)}"
              placeholder="Pilih atau ketik kegiatan"
              value="${escapeSpjFormValue(activityName)}"
              onfocus="populateDraftRkasActivityOptions(this)"
              oninput="populateDraftRkasActivityOptions(this)"
              onblur="hideDraftRkasSuggestions(this)"
              onkeydown="handleDraftRkasSuggestionKeydown(event,this)"
              onchange="updateDraftRkasActivityInput(${itemIndex},this)">
            <span class="draft-rkas-dropdown-arrow" aria-hidden="true">⌄</span>
          </div>`
          }
          ${draftRkasCopyButton(activityName, "nama kegiatan", true)}
        </div>
      </td>
      <td data-draft-rkas-column="1"><textarea class="draft-rkas-control draft-rkas-explanation" rows="2"
        aria-label="Penjelasan kegiatan ${escapeSpjFormValue(itemName)}"
        ${isFullyRealized ? 'readonly aria-readonly="true" title="Baris sudah terealisasi penuh."' : `oninput="updateDraftRkasText(${itemIndex},'explanation',this.value)"`}>${escapeSpjFormValue(item.explanation || "")}</textarea></td>
      <td data-draft-rkas-column="2" class="draft-rkas-account ${accountClass}">${draftRkasAccountCell(item)}</td>
      <td data-draft-rkas-column="3" class="draft-rkas-item ${itemClass}">${draftRkasItemCell(item, itemIndex)}</td>
      ${DRAFT_RKAS_MONTHS.map((month, monthIndex) => {
        const monthStatus = changeStatus.months?.[monthIndex] || "";
        const monthClasses = [];
        if (monthStatus === "removed") {
          monthClasses.push("is-draft-rkas-removed-month");
        } else if (monthStatus === "revised") {
          monthClasses.push("is-draft-rkas-revised");
        }
        if (draftRkasRealizedVolume(item, monthIndex) > 0) {
          monthClasses.push("is-draft-rkas-bku-month");
        }
        return `
          <td data-draft-rkas-column="${monthIndex + 4}" class="${monthClasses.join(" ")}"><input class="draft-rkas-control draft-rkas-volume" type="number" min="0" step="any"
            aria-label="Volume ${month} ${escapeSpjFormValue(itemName)}"
            value="${escapeSpjFormValue(item.monthly_volumes[monthIndex] || "")}"
            min="${draftRkasRealizedVolume(item, monthIndex)}"
            ${isFullyRealized ? 'readonly aria-readonly="true" title="Baris sudah terealisasi penuh."' : `oninput="updateDraftRkasVolume(${itemIndex},${monthIndex},this.value,this)"`}></td>`;
      }).join("")}
      <td data-draft-rkas-column="16" class="draft-rkas-unit ${unitClass}">${isBkuRealized ? `<span class="draft-rkas-readonly-value">${escapeSpjFormValue(item.satuan || "")}</span>` : draftRkasUnitCell(item, itemIndex)}</td>
      <td data-draft-rkas-column="17" class="draft-rkas-price-cell ${priceClass}">
        <input id="draft-rkas-price-${itemIndex}" class="draft-rkas-control draft-rkas-price${priceError ? " is-invalid" : ""}" type="text" inputmode="numeric" autocomplete="off"
          aria-label="Harga satuan ${escapeSpjFormValue(itemName)}"
          aria-invalid="${Boolean(priceError)}"
          aria-describedby="draft-rkas-price-error-${itemIndex}"
          value="${formatDraftRkasUnitPrice(item.unit_price)}"
          ${isFullyRealized ? 'readonly aria-readonly="true" title="Baris sudah terealisasi penuh."' : `oninput="updateDraftRkasUnitPrice(${itemIndex},this)"`}>
        <small>${draftRkasPriceHint(item)}</small>
        <small id="draft-rkas-price-error-${itemIndex}" class="draft-rkas-price-error"${priceError ? "" : " hidden"}>${escapeSpjFormValue(priceError)}</small>
      </td>
      <td data-draft-rkas-column="18" id="draft-rkas-amount-${itemIndex}" class="draft-rkas-amount ${amountClass}">${formatRupiah(draftRkasLineAmount(item))}</td>
      <td data-draft-rkas-column="19" class="draft-rkas-action">
        <div>
          <button type="button" class="btn btn-secondary btn-sm draft-rkas-duplicate" onclick="duplicateDraftRkasItem(${itemIndex})" ${isBkuRealized ? 'disabled title="Baris realisasi BKU tidak dapat diduplikat."' : ""}>Duplikat</button>
          <button type="button" class="btn btn-danger btn-sm draft-rkas-remove" onclick="removeDraftRkasItem(${itemIndex})" ${isBkuRealized ? 'disabled title="Baris realisasi BKU tidak dapat dihapus."' : ""}>Hapus</button>
        </div>
      </td>
    </tr>`;
}

function updateDraftRkasSaveButton() {
  const saveButton = document.getElementById("draft-rkas-save-button");
  const exportButton = document.getElementById("draft-rkas-export-button");
  if (!saveButton && !exportButton) return;
  if (exportButton) {
    exportButton.disabled =
      !draftRkasContext ||
      !buildDraftRkasExcelRows(draftRkasItems, isDraftRkasRemovedItem).length;
  }
  if (!saveButton) return;
  saveButton.disabled = activeDraftRkasItems().some((item) =>
    draftRkasPriceError(item),
  );
  saveButton.title = saveButton.disabled
    ? "Perbaiki harga yang ditandai merah sebelum menyimpan."
    : "";
}

function getDraftRkasColumnWidths() {
  let savedWidths = null;
  try {
    savedWidths = JSON.parse(
      localStorage.getItem(DRAFT_RKAS_COLUMN_WIDTHS_KEY) || "null",
    );
  } catch {
    savedWidths = null;
  }
  return DRAFT_RKAS_DEFAULT_COLUMN_WIDTHS.map((defaultWidth, index) => {
    const savedWidth = Number(savedWidths?.[index]);
    return Number.isFinite(savedWidth)
      ? Math.min(
          DRAFT_RKAS_MAX_COLUMN_WIDTHS[index],
          Math.max(DRAFT_RKAS_MIN_COLUMN_WIDTHS[index], savedWidth),
        )
      : defaultWidth;
  });
}

function getDraftRkasFrozenColumnCount() {
  const count = Number(
    localStorage.getItem(DRAFT_RKAS_FROZEN_COLUMNS_KEY) || 0,
  );
  return Number.isInteger(count)
    ? Math.min(DRAFT_RKAS_DEFAULT_COLUMN_WIDTHS.length, Math.max(0, count))
    : 0;
}

function getDraftRkasHiddenColumns() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(DRAFT_RKAS_HIDDEN_COLUMNS_KEY) || "[]",
    );
    return new Set(
      Array.isArray(saved)
        ? saved.filter(
            (index) =>
              Number.isInteger(index) &&
              index >= 0 &&
              index < DRAFT_RKAS_COLUMN_LABELS.length,
          )
        : [],
    );
  } catch {
    return new Set();
  }
}

function getDraftRkasSortState() {
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_RKAS_SORT_KEY) || "null");
    if (
      Number.isInteger(saved?.columnIndex) &&
      saved.columnIndex >= 0 &&
      saved.columnIndex < DRAFT_RKAS_COLUMN_LABELS.length - 1 &&
      ["asc", "desc"].includes(saved.direction)
    ) {
      return saved;
    }
  } catch {
    return null;
  }
  return null;
}

function getDraftRkasFilters() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(DRAFT_RKAS_FILTERS_KEY) || "{}",
    );
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(
      Object.entries(saved).filter(
        ([column, values]) =>
          Number.isInteger(Number(column)) &&
          Number(column) >= 0 &&
          Number(column) < DRAFT_RKAS_COLUMN_LABELS.length - 1 &&
          Array.isArray(values) &&
          values.every((value) => typeof value === "string"),
      ),
    );
  } catch {
    return {};
  }
}

function saveDraftRkasFilters(filters) {
  if (Object.keys(filters).length) {
    localStorage.setItem(DRAFT_RKAS_FILTERS_KEY, JSON.stringify(filters));
  } else {
    localStorage.removeItem(DRAFT_RKAS_FILTERS_KEY);
  }
}

function draftRkasFilterDisplayValue(item, columnIndex) {
  const value = getDraftRkasColumnValue(
    item,
    columnIndex,
    draftRkasLineAmount,
  );
  if (draftRkasFilterKey(value) === "") return "(Kosong)";
  if (columnIndex === 17 || columnIndex === 18) {
    return formatRupiah(Number(value) || 0);
  }
  return String(value);
}

function draftRkasFilterOptions(columnIndex) {
  const options = new Map();
  activeDraftRkasItems().forEach((item) => {
    const value = getDraftRkasColumnValue(
      item,
      columnIndex,
      draftRkasLineAmount,
    );
    const key = draftRkasFilterKey(value);
    if (!options.has(key)) {
      options.set(key, draftRkasFilterDisplayValue(item, columnIndex));
    }
  });
  return [...options]
    .map(([key, label]) => ({ key, label }))
    .sort((first, second) =>
      first.label.localeCompare(second.label, "id-ID", {
        numeric: true,
        sensitivity: "base",
      }),
    );
}

function updateDraftRkasFilterOptions(details, columnIndex) {
  const list = details.querySelector(".draft-rkas-column-filter-options");
  if (!list) return;
  const options = draftRkasFilterOptions(columnIndex);
  const filters = getDraftRkasFilters();
  const selectedValues = filters[columnIndex];
  list.innerHTML = options.length
    ? options
        .map(
          ({ key, label }) => `<label data-filter-label="${escapeSpjFormValue(label.toLocaleLowerCase())}"><input type="checkbox" value="${escapeSpjFormValue(key)}" ${!selectedValues || selectedValues.includes(key) ? "checked" : ""}>${escapeSpjFormValue(label)}</label>`,
        )
        .join("")
    : '<span class="draft-rkas-column-filter-empty">Tidak ada nilai.</span>';
}

function applyDraftRkasFilterSelection(details, columnIndex) {
  const list = details.querySelector(".draft-rkas-column-filter-options");
  if (!list) return;
  const options = [...list.querySelectorAll('input[type="checkbox"]')];
  const selectedValues = options
    .filter((input) => input.checked)
    .map((input) => input.value);
  const filters = getDraftRkasFilters();
  if (selectedValues.length === options.length) {
    delete filters[columnIndex];
  } else {
    filters[columnIndex] = selectedValues;
  }
  saveDraftRkasFilters(filters);
  details
    .querySelector(".draft-rkas-column-menu > summary")
    ?.classList.toggle("is-filter-active", columnIndex in filters);
  applyDraftRkasSearch();
}

function applyDraftRkasTableLayout(table, widths, frozenColumnCount) {
  const scroll = table.closest(".draft-rkas-table-scroll");
  const columns = table.querySelectorAll("colgroup col");
  const hiddenColumns = getDraftRkasHiddenColumns();
  widths.forEach((width, index) => {
    if (!columns[index]) return;
    columns[index].style.width = `${width}px`;
    columns[index].hidden = hiddenColumns.has(index);
  });
  table.style.width = `${Math.max(
    widths.reduce(
      (total, width, index) =>
        total + (hiddenColumns.has(index) ? 0 : width),
      0,
    ),
    scroll?.clientWidth || 0,
  )}px`;

  const offsets = [];
  widths.reduce((left, width, index) => {
    offsets[index] = left;
    return left + (hiddenColumns.has(index) ? 0 : width);
  }, 0);
  const frozenEdgeIndex = widths.reduce(
    (lastVisibleIndex, _width, index) =>
      index < frozenColumnCount && !hiddenColumns.has(index)
        ? index
        : lastVisibleIndex,
    -1,
  );
  table.querySelectorAll("[data-draft-rkas-column]").forEach((cell) => {
    const columnIndex = Number(cell.dataset.draftRkasColumn);
    cell.hidden = hiddenColumns.has(columnIndex);
    const frozen = columnIndex < frozenColumnCount;
    cell.classList.toggle("is-frozen", frozen);
    cell.classList.toggle(
      "is-frozen-edge",
      frozen && columnIndex === frozenEdgeIndex,
    );
    if (frozen) {
      cell.style.position = "sticky";
      cell.style.left = `${offsets[columnIndex]}px`;
      cell.style.zIndex = cell.closest("thead")
        ? cell.parentElement.rowIndex === 0
          ? "9"
          : "8"
        : "2";
    } else {
      cell.style.removeProperty("position");
      cell.style.removeProperty("left");
      cell.style.removeProperty("z-index");
    }
  });
  const visibleColumnCount =
    DRAFT_RKAS_COLUMN_LABELS.length - hiddenColumns.size;
  table.querySelectorAll(
    ".draft-rkas-add-row td, .draft-rkas-empty-row td, #draft-rkas-no-search-results td",
  ).forEach((cell) => {
    cell.colSpan = Math.max(1, visibleColumnCount);
  });
  const monthGroup = table.querySelector(".draft-rkas-month-group");
  const visibleMonthCount = DRAFT_RKAS_MONTHS.reduce(
    (count, _month, index) =>
      count + (hiddenColumns.has(index + 4) ? 0 : 1),
    0,
  );
  if (monthGroup) {
    monthGroup.hidden = visibleMonthCount === 0;
    monthGroup.colSpan = Math.max(1, visibleMonthCount);
  }
  const footerLabel = table.querySelector("[data-draft-rkas-footer-label]");
  const footerLabelSpan = DRAFT_RKAS_COLUMN_LABELS.slice(0, 18).reduce(
    (count, _label, index) => count + (hiddenColumns.has(index) ? 0 : 1),
    0,
  );
  if (footerLabel) {
    footerLabel.hidden = footerLabelSpan === 0;
    footerLabel.colSpan = Math.max(1, footerLabelSpan);
  }
}

function bindDraftRkasColumnResizers(table) {
  const widths = getDraftRkasColumnWidths();
  const frozenColumnCount = getDraftRkasFrozenColumnCount();
  applyDraftRkasTableLayout(table, widths, frozenColumnCount);
  table.querySelectorAll(".draft-rkas-column-resizer").forEach((handle) => {
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const columnIndex = Number(handle.dataset.columnIndex);
      const startX = event.clientX;
      const startWidth = widths[columnIndex];
      document.body.classList.add("is-resizing-draft-rkas-column");

      const onMove = (moveEvent) => {
        widths[columnIndex] = Math.min(
          DRAFT_RKAS_MAX_COLUMN_WIDTHS[columnIndex],
          Math.max(
            DRAFT_RKAS_MIN_COLUMN_WIDTHS[columnIndex],
            startWidth + moveEvent.clientX - startX,
          ),
        );
        applyDraftRkasTableLayout(
          table,
          widths,
          getDraftRkasFrozenColumnCount(),
        );
      };
      const onFinish = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onFinish);
        window.removeEventListener("pointercancel", onFinish);
        document.body.classList.remove("is-resizing-draft-rkas-column");
        localStorage.setItem(
          DRAFT_RKAS_COLUMN_WIDTHS_KEY,
          JSON.stringify(widths),
        );
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onFinish);
      window.addEventListener("pointercancel", onFinish);
    });
    handle.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const columnIndex = Number(handle.dataset.columnIndex);
      const adjustment = event.key === "ArrowRight" ? 10 : -10;
      widths[columnIndex] = Math.min(
        DRAFT_RKAS_MAX_COLUMN_WIDTHS[columnIndex],
        Math.max(
          DRAFT_RKAS_MIN_COLUMN_WIDTHS[columnIndex],
          widths[columnIndex] + adjustment,
        ),
      );
      localStorage.setItem(
        DRAFT_RKAS_COLUMN_WIDTHS_KEY,
        JSON.stringify(widths),
      );
      applyDraftRkasTableLayout(table, widths, getDraftRkasFrozenColumnCount());
    });
  });
}

function draftRkasColumnMenu(index, label) {
  const isFrozen = index + 1 === getDraftRkasFrozenColumnCount();
  const sortState = getDraftRkasSortState();
  const isFilterActive = index in getDraftRkasFilters();
  const actions = [
    `<button type="button" data-draft-rkas-menu-action="freeze" data-column-index="${index}">${isFrozen ? "Batalkan pembekuan" : "Bekukan sampai kolom ini"}</button>`,
  ];
  if (index < DRAFT_RKAS_COLUMN_LABELS.length - 1) {
    actions.push(
      `<button type="button" data-draft-rkas-menu-action="sort" data-column-index="${index}" data-sort-direction="asc">Urutkan A-Z / kecil-besar</button>`,
      `<button type="button" data-draft-rkas-menu-action="sort" data-column-index="${index}" data-sort-direction="desc">Urutkan Z-A / besar-kecil</button>`,
    );
    if (sortState?.columnIndex === index) {
      actions.push(
        `<button type="button" data-draft-rkas-menu-action="clear-sort">Hapus urutan</button>`,
      );
    }
  }
  actions.push(
    `<button type="button" data-draft-rkas-menu-action="hide" data-column-index="${index}">Sembunyikan kolom</button>`,
  );
  const filter = index < DRAFT_RKAS_COLUMN_LABELS.length - 1
    ? `<section class="draft-rkas-column-filter"><strong>Filter nilai</strong><input type="search" class="draft-rkas-column-filter-search" placeholder="Cari nilai..." aria-label="Cari nilai untuk ${escapeSpjFormValue(label)}"><div class="draft-rkas-column-filter-actions"><button type="button" data-draft-rkas-filter-select-all>Pilih semua</button><button type="button" data-draft-rkas-filter-clear>Bersihkan</button></div><div class="draft-rkas-column-filter-options" aria-label="Nilai yang ditampilkan untuk ${escapeSpjFormValue(label)}"></div></section>`
    : "";
  return `<details class="draft-rkas-column-menu" data-draft-rkas-column-menu="${index}"><summary class="${isFilterActive ? "is-filter-active" : ""}" title="Atur kolom ${escapeSpjFormValue(label)}" aria-label="Atur kolom ${escapeSpjFormValue(label)}"><span aria-hidden="true">⋮</span></summary><div class="draft-rkas-column-menu-items" popover="auto">${actions.join("")}${filter}</div></details>`;
}

function draftRkasColumnResizer(index, label) {
  return `<span class="draft-rkas-column-resizer" data-column-index="${index}" role="separator" aria-orientation="vertical" aria-label="Ubah lebar kolom ${label}" tabindex="0" title="Seret atau gunakan tombol panah kiri dan kanan"></span>`;
}

function draftRkasColumnVisibilityMenu() {
  const hiddenColumns = getDraftRkasHiddenColumns();
  return `<details class="draft-rkas-column-visibility"><summary>Kolom</summary><div class="draft-rkas-column-visibility-items"><strong>Tampilkan kolom</strong>${DRAFT_RKAS_COLUMN_LABELS.map((label, index) => `<label><input type="checkbox" data-draft-rkas-column-toggle="${index}" aria-label="Tampilkan kolom ${escapeSpjFormValue(label)}" ${hiddenColumns.has(index) ? "" : "checked"}>${escapeSpjFormValue(label)}</label>`).join("")}</div></details>`;
}

function bindDraftRkasColumnMenus(container) {
  container.querySelectorAll("[data-draft-rkas-column-menu]").forEach((details) => {
    const columnIndex = Number(details.dataset.draftRkasColumnMenu);
    const options = details.querySelector(".draft-rkas-column-filter-options");
    const search = details.querySelector(".draft-rkas-column-filter-search");
    const menu = details.querySelector(".draft-rkas-column-menu-items");
    let repositionMenu = null;
    const updateMenuPosition = () => {
      if (!menu?.matches(":popover-open")) return;
      const position = getDraftRkasMenuPosition(
        details.querySelector("summary").getBoundingClientRect(),
        menu.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
      );
      menu.style.left = `${position.left}px`;
      menu.style.top = `${position.top}px`;
    };
    details.addEventListener("toggle", () => {
      if (!details.open) {
        if (repositionMenu) {
          window.removeEventListener("resize", repositionMenu);
          window.removeEventListener("scroll", repositionMenu, true);
          repositionMenu = null;
        }
        if (menu?.matches(":popover-open")) menu.hidePopover();
        if (options) options.replaceChildren();
        return;
      }
      updateDraftRkasFilterOptions(details, columnIndex);
      if (search) search.value = "";
      if (!menu || typeof menu.showPopover !== "function") return;
      menu.showPopover();
      repositionMenu = updateMenuPosition;
      updateMenuPosition();
      window.addEventListener("resize", repositionMenu);
      window.addEventListener("scroll", repositionMenu, true);
    });
    menu?.addEventListener("beforetoggle", (event) => {
      if (event.newState === "closed" && details.open) {
        details.open = false;
      }
    });
    search?.addEventListener("input", () => {
      const query = search.value.trim().toLocaleLowerCase();
      options?.querySelectorAll("label").forEach((label) => {
        label.hidden = !matchesDraftRkasSearch(query, [
          label.dataset.filterLabel,
        ]);
      });
    });
    options?.addEventListener("change", (event) => {
      if (event.target.matches('input[type="checkbox"]')) {
        applyDraftRkasFilterSelection(details, columnIndex);
      }
    });
    details
      .querySelector("[data-draft-rkas-filter-select-all]")
      ?.addEventListener("click", () => {
        options?.querySelectorAll('input[type="checkbox"]').forEach((input) => {
          input.checked = true;
        });
        applyDraftRkasFilterSelection(details, columnIndex);
      });
    details
      .querySelector("[data-draft-rkas-filter-clear]")
      ?.addEventListener("click", () => {
        const filters = getDraftRkasFilters();
        delete filters[columnIndex];
        saveDraftRkasFilters(filters);
        updateDraftRkasFilterOptions(details, columnIndex);
        details
          .querySelector("summary")
          ?.classList.remove("is-filter-active");
        applyDraftRkasSearch();
      });
  });

  container.querySelectorAll("[data-draft-rkas-menu-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const columnIndex = Number(button.dataset.columnIndex);
      if (button.dataset.draftRkasMenuAction === "freeze") {
        const currentCount = getDraftRkasFrozenColumnCount();
        const nextCount =
          currentCount === columnIndex + 1 ? 0 : columnIndex + 1;
        localStorage.setItem(DRAFT_RKAS_FROZEN_COLUMNS_KEY, String(nextCount));
      } else if (button.dataset.draftRkasMenuAction === "hide") {
        const hiddenColumns = getDraftRkasHiddenColumns();
        hiddenColumns.add(columnIndex);
        localStorage.setItem(
          DRAFT_RKAS_HIDDEN_COLUMNS_KEY,
          JSON.stringify([...hiddenColumns]),
        );
      } else if (button.dataset.draftRkasMenuAction === "sort") {
        localStorage.setItem(
          DRAFT_RKAS_SORT_KEY,
          JSON.stringify({
            columnIndex,
            direction: button.dataset.sortDirection,
          }),
        );
      } else if (button.dataset.draftRkasMenuAction === "clear-sort") {
        localStorage.removeItem(DRAFT_RKAS_SORT_KEY);
      }
      renderDraftRkas();
    });
  });

  container.querySelectorAll("[data-draft-rkas-column-toggle]").forEach((input) => {
    input.addEventListener("change", () => {
      const columnIndex = Number(input.dataset.draftRkasColumnToggle);
      const hiddenColumns = getDraftRkasHiddenColumns();
      if (input.checked) hiddenColumns.delete(columnIndex);
      else hiddenColumns.add(columnIndex);
      localStorage.setItem(
        DRAFT_RKAS_HIDDEN_COLUMNS_KEY,
        JSON.stringify([...hiddenColumns]),
      );
      applyDraftRkasTableLayout(
        container.querySelector(".draft-rkas-table"),
        getDraftRkasColumnWidths(),
        getDraftRkasFrozenColumnCount(),
      );
    });
  });

  const table = container.querySelector(".draft-rkas-table");
  table?.addEventListener("input", (event) => {
    if (
      event.target.matches(
        ".draft-rkas-filter-search, .draft-rkas-column-filter-search",
      )
    ) {
      return;
    }
    applyDraftRkasSearch();
  });
  table?.addEventListener("change", (event) => {
    if (!event.target.closest(".draft-rkas-column-filter-options")) {
      applyDraftRkasSearch();
    }
  });
}

function refreshDraftRkasChangeHighlight(itemIndex = null) {
  const container = document.getElementById("draft-rkas-list");
  if (!container) return;
  const rows =
    itemIndex == null
      ? container.querySelectorAll("[data-draft-rkas-row]")
      : [
          container.querySelector(
            `[data-draft-rkas-row="${itemIndex}"]`,
          ),
        ].filter(Boolean);
  rows.forEach((row) => {
      const itemIndex = Number(row.dataset.draftRkasRow);
      const item = draftRkasItems[itemIndex];
      if (!item) return;
      const status = getDraftRkasChangeStatus(item);
      row.classList.remove("is-draft-rkas-new", "is-draft-rkas-removed");
      if (status.type === "new") row.classList.add("is-draft-rkas-new");
      if (status.type === "removed") row.classList.add("is-draft-rkas-removed");

      const fields = [
        [0, status.activity],
        [2, status.account],
        [3, status.item],
        [16, status.unit],
        [17, status.price],
        [18, status.amount],
      ];
      for (const [columnIndex, revised] of fields) {
        const cell = row.querySelector(
          `[data-draft-rkas-column="${columnIndex}"]`,
        );
        cell?.classList.toggle("is-draft-rkas-revised", Boolean(revised));
      }
      for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
        const cell = row.querySelector(
          `[data-draft-rkas-column="${monthIndex + 4}"]`,
        );
        if (!cell) continue;
        cell.classList.remove(
          "is-draft-rkas-revised",
          "is-draft-rkas-removed-month",
        );
        const monthStatus = status.months?.[monthIndex] || "";
        if (monthStatus === "removed") {
          cell.classList.add("is-draft-rkas-removed-month");
        } else if (monthStatus === "revised") {
          cell.classList.add("is-draft-rkas-revised");
        }
      }
    });
}

function draftRkasHeaderCell(
  index,
  className = "",
  rowspan = 2,
  headerText = null,
) {
  const label = DRAFT_RKAS_COLUMN_LABELS[index];
  const sortState = getDraftRkasSortState();
  const ariaSort =
    sortState?.columnIndex === index
      ? sortState.direction === "asc"
        ? "ascending"
        : "descending"
      : "none";
  return `<th rowspan="${rowspan}" data-draft-rkas-column="${index}" aria-sort="${ariaSort}" class="${className}">${escapeSpjFormValue(headerText ?? label)}${draftRkasColumnMenu(index, label)}${draftRkasColumnResizer(index, label)}</th>`;
}

function renderDraftRkas() {
  const container = document.getElementById("draft-rkas-list");
  if (!container) return;
  closeDraftRkasSuggestionPopover();
  const rows = sortDraftRkasItems(
    draftRkasItems,
    getDraftRkasSortState(),
    draftRkasLineAmount,
  )
    .filter(({ item }) => !isDraftRkasRemovedItem(item))
    .map(({ item, index }) => draftRkasRowHtml(item, index))
    .join("");
  container.innerHTML = `
    <div class="draft-rkas-table-scroll">
      <table class="draft-rkas-table">
        <colgroup>${DRAFT_RKAS_DEFAULT_COLUMN_WIDTHS.map(() => "<col>").join("")}</colgroup>
        <thead>
          <tr>
            ${draftRkasHeaderCell(0, "draft-rkas-activity-head")}
            ${draftRkasHeaderCell(1, "draft-rkas-explanation-head")}
            ${draftRkasHeaderCell(2, "draft-rkas-account")}
            ${draftRkasHeaderCell(3, "draft-rkas-item-head")}
            <th colspan="12" class="draft-rkas-month-group">Volume per Bulan</th>
            ${draftRkasHeaderCell(16, "draft-rkas-unit")}
            ${draftRkasHeaderCell(17, "draft-rkas-price-cell")}
            ${draftRkasHeaderCell(18, "draft-rkas-amount")}
            ${draftRkasHeaderCell(19, "draft-rkas-action")}
          </tr>
          <tr>${DRAFT_RKAS_MONTHS.map((month, monthIndex) => draftRkasHeaderCell(monthIndex + 4, "draft-rkas-month", 1, month)).join("")}</tr>
        </thead>
        <tbody>
          ${rows || `<tr class="draft-rkas-empty-row"><td colspan="${DRAFT_RKAS_COLUMN_LABELS.length}" class="draft-rkas-empty">Belum ada baris Draft RKAS.</td></tr>`}
          <tr class="draft-rkas-add-row">
            <td colspan="${DRAFT_RKAS_COLUMN_LABELS.length}">
              <button type="button" onclick="addDraftRkasRow()" ${!draftRkasContext ? "disabled" : ""}>
                <span aria-hidden="true">+</span> Tambah baris
              </button>
            </td>
          </tr>
          <tr id="draft-rkas-no-search-results" hidden><td colspan="${DRAFT_RKAS_COLUMN_LABELS.length}" class="draft-rkas-empty">Tidak ditemukan data yang cocok.</td></tr>
        </tbody>
        <tfoot><tr>
          <th colspan="18" data-draft-rkas-footer-label>Jumlah Anggaran</th>
          <th id="draft-rkas-footer-total" data-draft-rkas-column="18" class="draft-rkas-footer-total">${formatRupiah(activeDraftRkasItems().reduce((sum, item) => sum + draftRkasLineAmount(item), 0))}</th>
          <th data-draft-rkas-column="19"></th>
        </tr></tfoot>
      </table>
    </div>
    <div class="draft-rkas-table-tools">
      ${draftRkasColumnVisibilityMenu()}
      <div class="draft-rkas-change-legend" aria-label="Status perubahan Draft RKAS">
        <span><i class="draft-rkas-change-key is-draft-rkas-new"></i>Baru</span>
        <span><i class="draft-rkas-change-key is-draft-rkas-revised"></i>Direvisi</span>
      </div>
    </div>`;
  const table = container.querySelector(".draft-rkas-table");
  bindDraftRkasColumnResizers(table);
  bindDraftRkasColumnMenus(container);
  updateDraftRkasSaveButton();
  applyDraftRkasSearch();
  updateDraftRkasTotals();
}

async function exportDraftRkasExcel() {
  if (!draftRkasContext) {
    showToast("Warning!", "Pilih konteks RKAS sebelum mengekspor.");
    return;
  }

  const rows = buildDraftRkasExcelRows(
    draftRkasItems,
    isDraftRkasRemovedItem,
  );
  if (!rows.length) {
    showToast("Warning!", "Tidak ada baris aktif Draft RKAS untuk diekspor.");
    return;
  }

  const budgetName =
    draftRkasContext.budget_name ||
    draftRkasContext.budget_label ||
    "Anggaran";
  try {
    const response = await apiFetch(`${API_BASE}/rkas/draft/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fiscal_year: Number(draftRkasContext.fiscal_year) || 0,
        budget_name: budgetName,
        rows,
      }),
    });
    if (!response.ok) {
      let detail = "";
      try {
        const result = await response.json();
        detail = result.detail ? ` ${result.detail}` : "";
      } catch {
        detail = "";
      }
      throw new Error(`Ekspor Excel gagal (${response.status}).${detail}`);
    }

    const blob = await response.blob();
    const disposition = response.headers.get("Content-Disposition") || "";
    const filenameMatch = disposition.match(/filename="([^"]+)"/i);
    const fallbackName = `Draft_RKAS_${draftRkasContext.fiscal_year || "RKAS"}_${budgetName}.xlsx`;
    const filename =
      filenameMatch?.[1] ||
      fallbackName
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
        .replace(/\s+/g, "_")
        .slice(0, 120);
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
    showToast("Berhasil!", `${rows.length} baris Draft RKAS diekspor ke Excel.`);
  } catch (error) {
    showToast(
      "Error!",
      error instanceof Error ? error.message : "Ekspor Excel gagal.",
    );
  }
}

function addDraftRkasRow() {
  if (!draftRkasContext) {
    showToast("Warning!", "Pilih konteks RKAS sebelum menambahkan barang.");
    return;
  }
  const body = document.querySelector(".draft-rkas-table tbody");
  const addRow = body?.querySelector(".draft-rkas-add-row");
  if (!body || !addRow) return;
  draftRkasItems.push({
    is_new: true,
    master_barang_arkas_id: null,
    activity_name: "",
    explanation: "",
    id_barang: "",
    kode_rekening: "",
    nama_barang: "",
    nama_barang_custom: "",
    satuan: "",
    harga_terendah: null,
    harga_tertinggi: null,
    monthly_volumes: Array(12).fill(0),
    unit_price: null,
  });
  draftRkasDirty = true;
  const itemIndex = draftRkasItems.length - 1;
  renderDraftRkas();
  const row = document.querySelector(
    `[data-draft-rkas-row="${itemIndex}"] .draft-rkas-activity-input`,
  );
  row?.scrollIntoView({ block: "nearest", inline: "nearest" });
  row?.focus();
}

async function saveDraftRkas() {
  if (!draftRkasContext) {
    showToast("Warning!", "Pilih konteks RKAS sebelum menyimpan draft.");
    return;
  }
  const draftTotal = activeDraftRkasItems().reduce(
    (total, item) => total + draftRkasLineAmount(item),
    0,
  );
  const balance = calculateRkasPaguBalance(draftRkasBudget, draftTotal);
  if (balance.paguDifference > 0) {
    showToast(
      "Warning!",
      `Jumlah Draft melebihi Pagu RKAS sebesar ${formatRupiah(balance.paguDifference)}. Sesuaikan Draft atau periksa realisasi BKU sebelum menyimpan.`,
    );
    return;
  }
  const items = [];
  const duplicateItems = [];
  for (const item of draftRkasItems.filter(
    (draftItem) =>
      draftItem.master_barang_arkas_id != null ||
      draftItem.source_item_id ||
      draftItem.source_snapshot ||
      String(draftItem.nama_barang_custom || "").trim(),
  )) {
    const isRemoved = isDraftRkasRemovedItem(item);
    if (!isRemoved) {
      if (
        duplicateItems.some((duplicate) =>
          draftRkasDuplicateMatches(duplicate, item),
        )
      ) {
        showToast(
          "Warning!",
          "Draft RKAS memiliki baris dengan kegiatan, rekening, barang, satuan, dan harga satuan yang sama.",
        );
        return;
      }
      duplicateItems.push(item);
    }
    const monthlyVolumes = isRemoved
      ? Array(12).fill(0)
      : item.monthly_volumes.map((volume) =>
          volume === "" ? 0 : Number(volume),
        );
    if (
      monthlyVolumes.length !== 12 ||
      monthlyVolumes.some((volume) => !Number.isFinite(volume) || volume < 0)
    ) {
      showToast(
        "Warning!",
        "Volume bulanan harus berupa angka nol atau lebih.",
      );
      return;
    }
    const unitPrice =
      item.unit_price === null || item.unit_price === ""
        ? null
        : Number(item.unit_price);
    if (!item.source_snapshot) {
      const base = findDraftRkasBaseItem(item);
      if (base) {
        const reference = findDraftRkasReferenceForBaseItem(base);
        item.source_item_id = item.source_item_id || base.item_id;
        item.source_snapshot = draftRkasSourceIdentity(
          base,
          reference?.nama_barang || base.source_description,
          item.master_barang_arkas_id ?? reference?.id ?? null,
        );
      }
    }
    items.push({
      master_barang_arkas_id: item.master_barang_arkas_id ?? null,
      source_item_id: item.source_item_id || null,
      source_snapshot: item.source_snapshot || null,
      activity_code: draftRkasActivityCode(item),
      activity_name: item.activity_name || "",
      unit: item.satuan || "",
      explanation: item.explanation || "",
      nama_barang_custom: item.nama_barang_custom || "",
      monthly_volumes: monthlyVolumes,
      unit_price: unitPrice,
      is_bku_realized: Boolean(item.has_bku_realization),
      is_bku_remainder: Boolean(item.has_bku_remainder),
      is_removed: isRemoved,
    });
  }

  try {
    const response = await apiFetch(`${API_BASE}/rkas/draft/items`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fiscal_year: draftRkasContext.fiscal_year,
        source_fund_id: draftRkasContext.source_fund_id,
        budget_id: draftRkasContext.budget_id,
        items,
      }),
    });
    const result = await response.json();
    if (!response.ok || result.status !== "success") {
      throw new Error(result.detail || "Gagal menyimpan Draft RKAS.");
    }
    draftRkasDirty = false;
    showToast("Berhasil!", "Draft RKAS berhasil disimpan.");
  } catch (error) {
    showToast("Error!", error.message || "Gagal menyimpan Draft RKAS.");
  }
}

function handleDraftRkasSaveShortcut(event) {
  if (
    activeTab !== "draft-rkas" ||
    (!event.ctrlKey && !event.metaKey) ||
    event.altKey ||
    event.key.toLowerCase() !== "s" ||
    document.querySelector(".ui-dialog-overlay") ||
    (document.getElementById("popup-overlay")?.style.display || "none") !==
      "none"
  ) {
    return;
  }
  event.preventDefault();
  const saveButton = document.getElementById("draft-rkas-save-button");
  if (saveButton && !saveButton.disabled) {
    if (
      document.activeElement instanceof HTMLInputElement &&
      document.activeElement.classList.contains("draft-rkas-suggestion-input")
    ) {
      document.activeElement.blur();
    }
    saveButton.click();
  }
}

document.addEventListener("keydown", handleDraftRkasSaveShortcut);

function renderBkuShopIdentity(item) {
  const name = String(item.nama_toko || "").trim();
  const details = [
    item.alamat_toko,
    item.no_telp_toko,
    item.npwp_toko ? `NPWP: ${item.npwp_toko}` : "",
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join(" | ");
  return `<td title="${escapeSpjFormValue(details)}">${escapeSpjFormValue(name || "-")}${
    details
      ? `<small style="display:block;color:#64748b;font-size:11px;">${escapeSpjFormValue(details)}</small>`
      : ""
  }</td>`;
}

function renderFiscalContext(item) {
  if (item.fiscal_year == null) {
    return '<small style="display:block;color:#64748b;font-size:11px;">Belum ditentukan</small>';
  }
  const context = [
    item.fiscal_year,
    item.source_fund_name || "Nama sumber dana tidak tersedia",
  ]
    .filter(Boolean)
    .map(escapeSpjFormValue)
    .join(" • ");
  return `<small style="display:block;color:#64748b;font-size:11px;">${context}</small>`;
}

function displayKwitansiNumber(item) {
  let number = String(item.nomor_kwitansi || "");
  if (item.source_fund_id || item.budget_id) {
    const internalScopeSuffix = `/${item.source_fund_id || "-"}-${item.budget_id || "-"}`;
    if (number.endsWith(internalScopeSuffix)) {
      number = number.slice(0, -internalScopeSuffix.length);
    }
  }
  return escapeSpjFormValue(number);
}

// Save data BKU
async function saveTransaksi() {
  if (!bkuData || !bkuData.transaksi || bkuData.transaksi.length === 0) {
    showToast("Warning!", "Tidak ada data BKU untuk disimpan");
    return;
  }

  // Step 1: request preview (no DB writes)
  showToast("info!", "Meminta preview sebelum menyimpan...");
  try {
    const previewRes = await apiFetch(
      `${API_BASE}/save-transaksi?force=false`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bkuData),
      },
    );

    if (!previewRes.ok) {
      const e = await previewRes.json();
      showToast("Error!", e.detail || "Gagal mendapatkan preview penyimpanan");
      return;
    }

    const preview = await previewRes.json();

    // If server returned a preview, ask for confirmation (especially if BPU rows would be removed)
    if (preview && preview.status === "preview") {
      const wouldDelete = preview.would_delete_rows || 0;
      const wouldDeleteBpu = preview.would_delete_bpu_rows || 0;
      const wouldInsert = preview.would_insert || 0;

      let msg = `Aksi ini akan menghapus ${wouldDelete} baris data Buku Kas Umum dan memasukkan ${wouldInsert} baris data Buku Kas Umum yang baru.`;
      if (wouldDeleteBpu > 0)
        msg += `\nIni juga akan menghapus data Buku Kas Umum yang mungkin sudah diperbaiki!`;
      msg += "\nApakah Anda yakin ingin melanjutkan?";

      if (
        !(await UI.confirm(msg, {
          title: "Konfirmasi Penyimpanan BKU",
          okText: "Ya, Simpan",
        }))
      ) {
        showToast("info!", "Simpan dibatalkan oleh pengguna.");
        return;
      }

      // User confirmed — perform actual save with force=true
      const finalRes = await apiFetch(`${API_BASE}/save-transaksi?force=true`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bkuData),
      });

      if (!finalRes.ok) {
        const err = await finalRes.json();
        showToast("Error!", err.detail || "Error menyimpan transaksi");
        return;
      }

      const result = await finalRes.json();
      showToast(
        "Berhasil!",
        `Berhasil menyimpan ${result.saved_count || 0} data BKU`,
      );

      // Refresh transaksi dari server
      try {
        const trxRes = await apiFetch(`${API_BASE}/transaksi`);
        if (!trxRes.ok) throw new Error("Gagal fetch transaksi");

        const trxJson = await trxRes.json();
        const transactions = trxJson.data || [];

        // Pertahankan kwitansi_list jika ada
        bkuData = {
          transaksi: transactions,
          kwitansi_list: bkuData?.kwitansi_list || [],
        };

        // Render ulang tabel
        renderBKUResult();
      } catch (refreshErr) {
        showToast(
          "Warning!",
          "Data disimpan tapi gagal refresh: " + refreshErr.message,
        );
        // Coba render ulang dengan data yang ada
        renderBKUResult();
      }
    } else if (preview && preview.status === "success") {
      // If server already applied (unlikely) show success
      showToast(
        "Berhasil!",
        `Berhasil menyimpan ${preview.saved_count || 0} data BKU`,
      );
    } else {
      showToast("Error!", preview?.detail || "Respon preview tidak dikenal");
    }
  } catch (err) {
    console.error("saveTransaksi error:", err);
    showToast("Error!", "Error: " + (err.message || err));
  }
}

// --------------------------
// BHP/BHM Upload & Mapping
// --------------------------
function updateBhpFileList() {
  const input = document.getElementById("bhpFile");
  const display = document.getElementById("selected-bhp-files");
  display.innerHTML = "";
  if (!input || !display) return;
  if (input.files.length > 24) {
    showToast("Error!", "Maksimal 24 file untuk BHP/BHM!");
    input.value = "";
    return;
  }
  if (input.files.length === 0) return;
  const title = document.createElement("div");
  title.style.cssText =
    "margin: 8px 0 6px 0; font-weight: bold; font-size: 13px; color: #333;";
  title.innerHTML = `${iconSvg("fileText", 14)} File BHP/BHM Terpilih (${input.files.length}/24):`;
  display.appendChild(title);
  Array.from(input.files).forEach((file, idx) => {
    const item = document.createElement("div");
    item.style.cssText = `background: #f8f9fa; padding:8px 12px; margin-bottom:6px; border-radius:6px; display:flex; justify-content:space-between; align-items:center;`;
    item.innerHTML = `<div style="overflow:hidden; white-space:nowrap; text-overflow:ellipsis; max-width:85%">${idx + 1}. ${file.name}</div><div style="color:#666; font-size:12px">${(file.size / 1024).toFixed(0)} KB</div>`;
    display.appendChild(item);
  });
}

function resetBhpSelection() {
  const input = document.getElementById("bhpFile");
  const display = document.getElementById("selected-bhp-files");
  if (input)
    try {
      input.value = "";
    } catch (e) {}
  if (display) display.innerHTML = "";
  const res = document.getElementById("bhp-result");
  if (res) res.innerHTML = "";
}

function resetBkuSelection() {
  const input = document.getElementById("bkuFile");
  const display = document.getElementById("selected-files");
  if (input)
    try {
      input.value = "";
    } catch (e) {}
  if (display) display.innerHTML = "";
  const res = document.getElementById("bku-result");
  if (res) res.innerHTML = "";
  // Clear any previously extracted data
  bkuData = null;
}

async function extractBHP() {
  const input = document.getElementById("bhpFile");
  if (!input || !input.files.length) {
    showToast("Error!", "Pilih file BHP/BHM terlebih dahulu!");
    return;
  }
  // BHP/BHM can be applied independently from BKU extraction — it directly updates transaksi table
  if (input.files.length > 24) {
    showToast("Error!", "Maksimal 24 file!");
    return;
  }

  const formData = new FormData();
  Array.from(input.files).forEach((f) => formData.append("files", f));
  const jenis = document.getElementById("bhp-type")
    ? document.getElementById("bhp-type").value
    : "BHP";
  formData.append("jenis", jenis);

  showToast(
    "Info!",
    `Sedang mengekstrak ${input.files.length} file ${jenis}...`,
  );

  try {
    const res = await apiFetch(`${API_BASE}/extract-bhp`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json();
      showToast("Error!", err.detail || "Gagal ekstrak BHP/BHM");
      return;
    }
    const json = await res.json();
    const bhpData = json.data || [];
    // Send extracted BHP data to backend to apply changes server-side
    try {
      const applyRes = await apiFetch(`${API_BASE}/apply-bhp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bhpData),
      });

      if (!applyRes.ok) {
        const err2 = await applyRes.json();
        showToast(
          "Error!",
          err2.detail || "Gagal menerapkan perbaikan BHP/BHM",
        );
        return;
      }

      const applyJson = await applyRes.json();
      const deleted = applyJson.deleted || 0;
      const inserted = applyJson.inserted || 0;
      window.lastBhpAppliedCount = inserted;

      // Refresh BKU data from server so frontend mirrors DB
      try {
        const trxRes = await apiFetch(`${API_BASE}/transaksi`);
        const trxJson = await trxRes.json();
        bkuData = { transaksi: trxJson.data || [] };
      } catch (err3) {
        showToast("Error!", "Gagal refresh transaksi: " + err3);
      }

      showToast(
        "Berhasil!",
        `Ekstrak selesai: ${deleted} baris diganti, ${inserted} baris dimasukkan`,
      );
      const resDiv = document.getElementById("bhp-result");
      if (resDiv)
        resDiv.innerHTML = `<div class="alert alert-info">Ekstrak selesai — <strong>${deleted}</strong> baris diganti, <strong>${inserted}</strong> baris dimasukkan.</div>`;
      renderBKUResult();
    } catch (err2) {
      showToast("Error!", "Error applying BHP/BHM: " + (err2.message || err2));
    }
  } catch (err) {
    showToast("Error!", "Error: " + (err.message || err));
  }
}

function normalizeNoBukti(v) {
  if (!v) return "";
  return v.toString().replace(/\s|\W/g, "").toLowerCase();
}

function normalizeDateToDDMMYYYY(input) {
  if (!input) return "";
  // Try parsing common formats
  let d = null;
  // If already dd-mm-yyyy or dd/mm/yyyy
  if (/^\d{2}[\-\/]\d{2}[\-\/]\d{4}$/.test(input)) {
    return input.replace(/\//g, "-");
  }
  // If yyyy-mm-dd
  if (/^\d{4}\-\d{2}\-\d{2}$/.test(input)) {
    const parts = input.split("-");
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  // Fallback: try Date parsing
  const tmp = new Date(input);
  if (!isNaN(tmp.getTime())) {
    const dd = String(tmp.getDate()).padStart(2, "0");
    const mm = String(tmp.getMonth() + 1).padStart(2, "0");
    const yyyy = tmp.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
  }
  return "";
}

function applyBhpToBKU(bhpItems) {
  if (!bkuData || !Array.isArray(bhpItems) || bhpItems.length === 0) return 0;
  let modified = 0;
  bhpItems.forEach((b) => {
    const nbRaw = (b.no_bukti || b["No Bukti"] || b["no_bukti"] || "")
      .toString()
      .trim();
    if (!nbRaw) return;
    const nb = normalizeNoBukti(nbRaw);
    // try exact matches first
    const matches = bkuData.transaksi.filter(
      (t) => normalizeNoBukti(t.no_bukti) === nb,
    );
    const candidates = matches.length
      ? matches
      : bkuData.transaksi.filter(
          (t) =>
            normalizeNoBukti(t.no_bukti || "").includes(nb) ||
            nb.includes(normalizeNoBukti(t.no_bukti || "")),
        );

    candidates.forEach((t) => {
      // Update tanggal (if present)
      const newTanggal = normalizeDateToDDMMYYYY(
        b.tanggal || b.Tanggal || b.tanggal_bhp || b.tgl || "",
      );
      if (newTanggal) t.tanggal = newTanggal;

      // Update harga_satuan (if present and numeric)
      const rawHarga =
        b.harga_satuan ||
        b["Harga Satuan"] ||
        b.harga ||
        b.harga_satuan_bhp ||
        "";
      const h = parseFloat(
        String(rawHarga)
          .toString()
          .replace(/[^0-9\-\.]/g, ""),
      );
      if (!isNaN(h) && h > 0) {
        t.harga_satuan = h;
      }

      // Recalculate pengeluaran from volume * harga_satuan
      const vol = parseFloat(t.volume) || 0;
      const harga = parseFloat(t.harga_satuan) || 0;
      t.pengeluaran = vol * harga;

      // NOTE: id barang and realisasi from BHP/BHM are intentionally ignored per spec
      modified++;
    });
  });
  return modified;
}

//load Kwitansi
async function loadKwitansiList() {
  const container = document.getElementById("kwitansi-list");
  renderAsyncPanel(container, "loading", "Memuat daftar SPJ");
  try {
    const params = new URLSearchParams(
      scopeFilterParams(document.getElementById("spj-scope-filter")?.value),
    );
    const thp = document.getElementById("spj-thp-filter")?.value || "all";
    const month = document.getElementById("spj-month-filter")?.value || "all";
    if (thp !== "all") params.set("thp", thp);
    if (month !== "all") params.set("month", month);
    const query = params.toString();
    const res = await apiFetch(
      `${API_BASE}/kwitansi${query ? `?${query}` : ""}`,
    );
    const json = await res.json();

    if (json.status !== "success" || !Array.isArray(json.data)) {
      throw new Error(json.detail || "Respons daftar SPJ tidak valid.");
    }
    // SIMPAN KE VARIABEL GLOBAL bkuData UNTUK PENCARIAN
    bkuData = {
      transaksi: bkuData?.transaksi || [],
      kwitansi_list: json.data,
    };
    _kwitansiList = json.data;
    renderKwitansiList(json.data);
  } catch (err) {
    renderAsyncPanel(
      container,
      "error",
      "Daftar SPJ gagal dimuat",
      err.message || "Periksa koneksi aplikasi, lalu coba lagi.",
    );
    showToast("Error!", "Gagal memuat data SPJ: " + err.message);
  }
}

async function exportKwitansiListExcel() {
  const params = new URLSearchParams(
    scopeFilterParams(document.getElementById("spj-scope-filter")?.value),
  );
  const thp = document.getElementById("spj-thp-filter")?.value || "all";
  const month = document.getElementById("spj-month-filter")?.value || "all";
  if (thp !== "all") params.set("thp", thp);
  if (month !== "all") params.set("month", month);

  try {
    showToast("Info!", "Membuat Excel Daftar Draft SPJ...");
    const query = params.toString();
    const response = await apiFetch(
      `${API_BASE}/kwitansi/export-excel${query ? `?${query}` : ""}`,
    );
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.detail || "Gagal mengekspor Daftar Draft SPJ.");
    }

    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "Daftar_Draft_SPJ.xlsx";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
    showToast("Berhasil!", "Excel Daftar Draft SPJ berhasil diunduh.");
  } catch (error) {
    showToast("Error!", error.message || "Gagal mengekspor Daftar Draft SPJ.");
  }
}

async function loadRekapPajak() {
  const list = document.getElementById("pajak-list");
  const requestId = ++arkasTaxLoadRequest;
  renderAsyncPanel(list, "loading", "Memuat rekap pajak tersimpan");
  try {
    await loadFiscalContexts();
    if (requestId !== arkasTaxLoadRequest) return;
    const query = scopeQueryString(
      document.getElementById("pajak-scope-filter")?.value,
    );
    const response = await apiFetch(
      `${API_BASE}/rekap-pajak${query ? `?${query}` : ""}`,
    );
    const result = await response.json();
    if (requestId !== arkasTaxLoadRequest) return;
    if (!response.ok || result.status !== "success") {
      throw new Error(result.detail || "Gagal memuat rekap pajak lokal.");
    }
    arkasTaxRows = result.data || [];
    renderRekapPajak(arkasTaxRows);
  } catch (error) {
    if (requestId !== arkasTaxLoadRequest) return;
    renderAsyncPanel(
      list,
      "error",
      "Rekap pajak gagal dimuat",
      error.message || "Gagal memuat rekap pajak lokal.",
    );
    showToast("Error!", error.message || "Gagal memuat rekap pajak lokal.");
  }
}

function renderRekapPajak(rows = arkasTaxRows) {
  const container = document.getElementById("pajak-list");
  if (!container) return;

  const thp = document.getElementById("pajak-thp-filter")?.value || "all";
  const month = document.getElementById("pajak-month-filter")?.value || "all";
  const filteredRows = (Array.isArray(rows) ? rows : []).filter((row) => {
    const date = parseTanggalToDate(row.tanggal);
    if (!date) return thp === "all" && month === "all";
    const rowMonth = date.getMonth() + 1;
    if (month !== "all" && rowMonth !== Number(month)) return false;
    if (thp === "1" && rowMonth > 6) return false;
    if (thp === "2" && rowMonth <= 6) return false;
    return true;
  });
  const totalNominal = filteredRows.reduce(
    (total, row) => total + (Number(row.nominal_pajak) || 0),
    0,
  );
  const totalWajibDisetor = filteredRows.reduce(
    (total, row) =>
      total +
      (String(row.ntpn || "").trim()
        ? 0
        : Number(row.nominal_wajib_disetor) || 0),
    0,
  );
  const stats = document.getElementById("pajak-stats");
  if (stats) {
    stats.textContent = `${filteredRows.length} transaksi • Pajak ${formatRupiah(totalNominal)} • Wajib disetor ${formatRupiah(totalWajibDisetor)}`;
  }

  const rowsHtml = filteredRows.length
    ? filteredRows
        .map((row, index) => {
          const percentage =
            row.persentase_pajak === null || row.persentase_pajak === undefined
              ? "-"
              : `${new Intl.NumberFormat("id-ID", {
                  maximumFractionDigits: 4,
                }).format(Number(row.persentase_pajak))}%`;
          return `<tr>
        <td style="text-align:center;">${index + 1}</td>
        <td>${escapeSpjFormValue(row.uraian || "-")}</td>
        <td>${escapeSpjFormValue(row.no_bukti || "-")}</td>
        <td>${escapeSpjFormValue(row.jenis_pajak || "-")}</td>
        <td style="text-align:right;">${percentage}</td>
        <td style="text-align:right;white-space:nowrap;">${formatRupiah(Number(row.nominal_pajak) || 0)}</td>
        <td style="text-align:right;white-space:nowrap;">${formatRupiah(String(row.ntpn || "").trim() ? 0 : Number(row.nominal_wajib_disetor) || 0)}</td>
        <td>${escapeSpjFormValue(row.ntpn || "-")}</td>
        <td>${renderFiscalContext(row)}</td>
      </tr>`;
        })
        .join("")
    : `<tr><td colspan="9" style="text-align:center;padding:32px;color:#64748b;">Tidak ada data pajak untuk filter yang dipilih.</td></tr>`;

  container.innerHTML = `<div class="table-scroll">
    <table class="main-table" style="min-width:900px;">
      <thead>
        <tr>
          <th style="width:55px;text-align:center;">No</th>
          <th>Uraian</th>
          <th style="width:160px;">No Bukti</th>
          <th style="width:130px;">Jenis Pajak</th>
          <th style="width:130px;text-align:right;">Persentase Pajak</th>
          <th style="width:180px;text-align:right;">Nominal Pajak</th>
          <th style="width:210px;text-align:right;">Nominal Pajak Wajib Disetor</th>
          <th style="width:170px;">NTPN</th>
          <th style="width:190px;">Keterangan</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
      <tfoot>
        <tr>
          <th colspan="5" style="text-align:right;">TOTAL</th>
          <th style="text-align:right;white-space:nowrap;">${formatRupiah(totalNominal)}</th>
          <th style="text-align:right;white-space:nowrap;">${formatRupiah(totalWajibDisetor)}</th>
          <th></th>
          <th></th>
        </tr>
      </tfoot>
    </table>
  </div>`;
}

// Generate Kwitansi
async function generateKwitansi() {
  const filterValue =
    document.getElementById("spj-scope-filter")?.value || "all";
  const scopeLabelText =
    document.getElementById("spj-scope-filter")?.selectedOptions?.[0]
      ?.textContent || "semua konteks";
  if (
    !(await UI.confirm(
      filterValue === "all"
        ? "Generate ulang semua Data SPJ? Data SPJ lama pada semua konteks akan diganti."
        : `Generate ulang Data SPJ untuk ${scopeLabelText}? Konteks lain tidak akan diubah.`,
      { title: "Generate Ulang SPJ", okText: "Ya, Generate" },
    ))
  ) {
    return;
  }

  try {
    const query = scopeQueryString(filterValue);
    const res = await apiFetch(
      `${API_BASE}/kwitansi/generate${query ? `?${query}` : ""}`,
      { method: "POST" },
    );
    const json = await res.json();
    if (!res.ok) throw new Error(json.detail || "Gagal membuat SPJ.");
    showToast("Berhasil!", `Berhasil generate ${json.generated} SPJ`);
    await loadKwitansiList();
  } catch (error) {
    showToast("Gagal!", error.message || "Gagal membuat SPJ.");
  }
}

// Download Kwitansi (SPJ) — RENDER PDF SEPENUHNYA DI FRONTEND
// Alur: GET /kwitansi/{id}/spj-data (JSON saja; tidak ada permintaan/ respons
// application/pdf dari backend) -> validasi payload -> buildSpjPdf() (pdfmake,
// font Arial via IPC Electron) -> unduh Blob dengan nama file aman.
async function downloadKwitansi(id, noBukti = "") {
  showToast("Info", "Mengunduh SPJ...");
  appLog("info", `downloadKwitansi: mulai render SPJ frontend id=${id}`);

  try {
    const response = await apiFetch(`${API_BASE}/kwitansi/${id}/spj-data`);

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(
        err.detail || `Gagal memuat data SPJ (HTTP ${response.status})`,
      );
    }

    // Validasi tipe konten: endpoint ini WAJIB JSON. Kalau backend (atau
    // proxy) mengirim application/pdf, hentikan di sini — alur baru tidak
    // boleh menerima PDF dari backend.
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("json")) {
      throw new Error(
        `Respons backend bukan JSON (Content-Type: ${contentType || "kosong"}); ` +
          "alur unduh SPJ hanya menerima data JSON untuk dirender di frontend",
      );
    }

    const payload = await response.json();
    if (payload.status !== "success" || !payload.data) {
      throw new Error(
        payload.detail || "Backend tidak mengirim payload SPJ yang valid",
      );
    }

    const paper = SPJ_PAPER_SIZES[getSpjPrintSettings().paperSize];
    payload.data.paper = {
      ...(payload.data.paper || {}),
      width_mm: paper.width,
      height_mm: paper.height,
    };
    setBackendOriginGetter(() => _backendOrigin);
    const blob = await buildSpjPdf(payload.data);
    if (!(blob instanceof Blob) || blob.size === 0) {
      throw new Error("Renderer frontend menghasilkan PDF kosong");
    }
    const objectUrl = window.URL.createObjectURL(blob);
    const downloadLink = document.createElement("a");
    downloadLink.href = objectUrl;
    const requestedFileName =
      noBukti || payload.data.document?.filename || String(id);
    const safeFileName =
      String(requestedFileName)
        .replace(/\.pdf$/i, "")
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
        .replace(/^[. ]+/, "")
        .slice(0, 120) || `kwitansi-${id}`;
    downloadLink.download = `SPJ-${safeFileName}.pdf`;

    document.body.appendChild(downloadLink);
    downloadLink.click();

    document.body.removeChild(downloadLink);
    window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000);
    appLog(
      "info",
      `downloadKwitansi: OK id=${id} file=${downloadLink.download} ukuran=${blob.size} byte (render frontend)`,
    );
    showToast("Berhasil!", "SPJ berhasil diunduh");
  } catch (err) {
    // Error JANGAN disembunyikan: tampilkan dan catat ke app.log.
    const msg = err?.message || String(err);
    appLog("error", `downloadKwitansi: GAGAL id=${id}: ${msg}`);
    console.error("downloadKwitansi gagal:", err);
    showToast("Error!", "Gagal membuat PDF SPJ: " + msg);
  }
}

function getSpjPrintSettings() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(SPJ_PRINT_SETTINGS_KEY) || "{}",
    );
    return {
      printerName: String(saved.printerName || ""),
      paperSize: SPJ_PAPER_SIZES[saved.paperSize] ? saved.paperSize : "f4",
    };
  } catch (error) {
    appLog(
      "warn",
      `Pengaturan cetak SPJ tidak valid: ${error.message || error}`,
    );
    return { printerName: "", paperSize: "f4" };
  }
}

async function openSpjPrintSettings() {
  if (!window.electronAPI?.getPrinters) {
    showToast(
      "Error!",
      "Pengaturan printer hanya tersedia di aplikasi desktop.",
    );
    return;
  }
  showPopup(`
    <div class="popup-content" style="max-width:520px;">
      <div class="popup-header">
        <h3 style="margin:0;">Atur Printer dan Ukuran Kertas</h3>
        <button class="btn btn-secondary" data-keyboard-action="cancel" onclick="closePopup()">Tutup</button>
      </div>
      <div class="popup-body">${renderAsyncStateMarkup({
        state: "loading",
        title: "Memuat daftar printer",
        detail: "Mengambil printer yang tersedia.",
      })}</div>
    </div>
  `);

  try {
    const [printers, settings] = await Promise.all([
      window.electronAPI.getPrinters(),
      Promise.resolve(getSpjPrintSettings()),
    ]);
    const popupBody = document.querySelector("#popup-overlay .popup-body");
    if (!popupBody) return;
    const printerOptions = [
      `<option value="">Printer default sistem</option>`,
      ...printers.map(
        (printer) =>
          `<option value="${escapeSpjFormValue(printer.name)}" ${
            printer.name === settings.printerName ? "selected" : ""
          }>${escapeSpjFormValue(printer.name)}${
            printer.isDefault ? " (Default)" : ""
          }</option>`,
      ),
    ].join("");
    popupBody.innerHTML = `
      <div class="form-group">
        <label for="spj-print-printer">Printer</label>
        <select id="spj-print-printer" class="form-control">${printerOptions}</select>
      </div>
      <div class="form-group">
        <label for="spj-print-paper">Ukuran kertas</label>
        <select id="spj-print-paper" class="form-control">
          ${Object.entries(SPJ_PAPER_SIZES)
            .map(
              ([key, paper]) =>
                `<option value="${key}" ${
                  settings.paperSize === key ? "selected" : ""
                }>${paper.label}</option>`,
            )
            .join("")}
        </select>
      </div>
      ${
        printers.length
          ? ""
          : `<div class="alert alert-warning">Tidak ada printer terdeteksi. Pilih printer default sistem atau sambungkan printer.</div>`
      }
      <div class="popup-footer" style="padding:0; border:0; background:none;">
        <button class="btn btn-primary" data-keyboard-action="save" onclick="saveSpjPrintSettings()">${iconSvg("check", 14)} Simpan Pengaturan</button>
      </div>
    `;
  } catch (error) {
    const message = error?.message || String(error);
    appLog("error", `Gagal memuat printer SPJ: ${message}`);
    showToast("Error!", `Gagal memuat daftar printer: ${message}`);
    closePopup();
  }
}

function saveSpjPrintSettings() {
  const paperSize = document.getElementById("spj-print-paper")?.value;
  if (!SPJ_PAPER_SIZES[paperSize]) {
    showToast("Error!", "Ukuran kertas yang dipilih tidak valid.");
    return;
  }
  const settings = {
    printerName: document.getElementById("spj-print-printer")?.value || "",
    paperSize,
  };
  localStorage.setItem(SPJ_PRINT_SETTINGS_KEY, JSON.stringify(settings));
  closePopup();
  showToast("Berhasil!", "Pengaturan printer dan ukuran kertas disimpan.");
}

async function printKwitansi(id, previewId = null, pdfBlob = null) {
  const item = _kwitansiList.find(
    (kwitansi) => Number(kwitansi.id) === Number(id),
  );
  const label = item?.nomor_kwitansi || String(id);
  let progressToast = null;
  try {
    if (!window.electronAPI?.printSpjHtml) {
      throw new Error("Fitur cetak hanya tersedia di aplikasi desktop.");
    }
    if (
      !_spjPreviewState?.pdfReady ||
      _spjPreviewState.previewId !== previewId
    ) {
      throw new Error(
        "PDF Preview bawaan belum siap. Tunggu dokumen tampil lalu coba lagi.",
      );
    }
    if (!(pdfBlob instanceof Blob) || pdfBlob.size === 0) {
      throw new Error(
        "PDF sumber untuk dicetak tidak tersedia. Muat ulang preview.",
      );
    }
    const settings = getSpjPrintSettings();
    progressToast = UI.notify({
      type: "info",
      title: "Mengirim ke printer",
      message: `Menyiapkan dokumen SPJ ${label} untuk printer...`,
      duration: 0,
    });
    const printHtml = await buildSpjPrintHtml(pdfBlob);
    await window.electronAPI.printSpjHtml(printHtml, settings.printerName);
    progressToast.remove();
    showToast("Berhasil!", `SPJ ${label} berhasil dikirim ke printer.`);
    return true;
  } catch (error) {
    const message = error?.message || String(error);
    progressToast?.remove();
    if (/print job cancel(?:ed|led)/i.test(message)) {
      appLog("warn", `printKwitansi: DIBATALKAN id=${id}: ${message}`);
      showToast("Info", `Pencetakan SPJ ${label} dibatalkan.`);
      return false;
    }
    appLog("error", `printKwitansi: GAGAL id=${id}: ${message}`);
    showToast("Error!", `Gagal mencetak SPJ ${label}: ${message}`);
    return false;
  }
}

function openSpjPrintPreview() {
  const items = Array.isArray(_kwitansiList) ? _kwitansiList.slice() : [];
  const firstPrintable = items.find((item) => item.nomor_kwitansi);
  if (!firstPrintable) {
    showToast(
      "Info",
      "Tidak ada SPJ bernomor pada daftar yang sedang ditampilkan.",
    );
    return;
  }
  void previewKwitansi(firstPrintable.id, { navigationItems: items });
}

let _spjPreviewState = null;
let _spjPreviewGeneration = 0;
let _pdfJsPromise = null;

function loadPdfJs() {
  if (!_pdfJsPromise) {
    _pdfJsPromise = Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ])
      .then(([pdfjsLib, worker]) => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = worker.default;
        return pdfjsLib;
      })
      .catch((error) => {
        _pdfJsPromise = null;
        throw error;
      });
  }
  return _pdfJsPromise;
}

async function buildSpjPrintHtml(blob) {
  const pdfjsLib = await loadPdfJs();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
  });
  const pdfDocument = await loadingTask.promise;
  const pages = [];
  const pageStyles = [];

  try {
    for (
      let pageNumber = 1;
      pageNumber <= pdfDocument.numPages;
      pageNumber += 1
    ) {
      const page = await pdfDocument.getPage(pageNumber);
      const pageViewport = page.getViewport({ scale: 1 });
      const renderScale = 2;
      const renderViewport = page.getViewport({ scale: renderScale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(renderViewport.width);
      canvas.height = Math.ceil(renderViewport.height);
      const renderTask = page.render({
        canvasContext: canvas.getContext("2d"),
        viewport: renderViewport,
      });
      await renderTask.promise;

      const pageWidthMm = (pageViewport.width * 25.4) / 72;
      const pageHeightMm = (pageViewport.height * 25.4) / 72;
      const pageName = `spj-page-${pageNumber}`;
      const imageData = canvas.toDataURL("image/png");
      pageStyles.push(`
        @page ${pageName} { size: ${pageWidthMm}mm ${pageHeightMm}mm; margin: 0; }
        .${pageName} { page: ${pageName}; width: ${pageWidthMm}mm; height: ${pageHeightMm}mm; }
      `);
      pages.push(
        `<section class="page ${pageName}"><img src="${imageData}" alt="Halaman ${pageNumber}"></section>`,
      );
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }

  return `<!doctype html>
    <html><head><meta charset="utf-8"><style>
      ${pageStyles.join("\n")}
      html, body { margin: 0; padding: 0; }
      .page { display: flex; break-after: page; page-break-after: always; overflow: hidden; }
      .page:last-child { break-after: auto; page-break-after: auto; }
      .page img { display: block; width: 100%; height: 100%; object-fit: fill; }
    </style></head><body>${pages.join("\n")}</body></html>`;
}

function disposeSpjPreview() {
  _spjPreviewGeneration += 1;
  const state = _spjPreviewState;
  _spjPreviewState = null;
  if (state?.previewId && window.electronAPI?.removeSpjPreviewPdf) {
    void window.electronAPI
      .removeSpjPreviewPdf(state.previewId)
      .catch((error) => {
        const message = error?.message || String(error);
        appLog(
          "error",
          `Gagal menghapus file PDF preview sementara: ${message}`,
        );
      });
  }
}

function buildSpjPreviewNavigation(items, selectedIndex, autoPrint, busy) {
  const currentItem = items[selectedIndex];
  return `
    <div class="spj-preview-navigation">
      <button type="button" class="btn btn-secondary btn-sm"
        onclick="navigateSpjPreviewByOffset(-1)" ${busy || selectedIndex <= 0 ? "disabled" : ""}>
        Sebelumnya
      </button>
      <label class="spj-preview-select-label" for="spj-preview-select">SPJ</label>
      <select id="spj-preview-select" class="form-control"
        onchange="navigateSpjPreview(this.value)" ${busy ? "disabled" : ""}>
        ${items
          .map((item, index) => {
            const label = item.nomor_kwitansi
              ? displayKwitansiNumber(item)
              : `DRAFT ${item.id}`;
            const detail = item.nama_kegiatan || item.nama_toko || "";
            return `<option value="${Number(item.id)}" ${index === selectedIndex ? "selected" : ""}>${escapeSpjFormValue(`${label} - ${detail}`)}</option>`;
          })
          .join("")}
      </select>
      <button type="button" class="btn btn-secondary btn-sm"
        onclick="navigateSpjPreviewByOffset(1)" ${busy || selectedIndex >= items.length - 1 ? "disabled" : ""}>
        Selanjutnya
      </button>
      <button type="button" class="btn btn-primary btn-sm"
        onclick="printCurrentSpjPreview()" ${busy || !currentItem?.nomor_kwitansi ? "disabled" : ""}>
        ${iconSvg("printer", 14)} Cetak
      </button>
      <label class="spj-preview-auto-print">
        <input id="spj-preview-auto-print" type="checkbox" ${autoPrint ? "checked" : ""}
          onchange="setSpjPreviewAutoPrint(this.checked)" ${busy ? "disabled" : ""}>
        Cetak otomatis
      </label>
    </div>
  `;
}

function renderSpjPreviewNavigation(state) {
  const navigation = document.getElementById("spj-preview-navigation");
  if (navigation && state === _spjPreviewState) {
    navigation.innerHTML = buildSpjPreviewNavigation(
      state.navigationItems,
      state.navigationIndex,
      state.autoPrint,
      state.busy,
    );
  }
}

function setSpjPreviewAutoPrint(checked) {
  if (!_spjPreviewState) return;
  _spjPreviewState.autoPrint = Boolean(checked);
}

async function printCurrentSpjPreview() {
  const state = _spjPreviewState;
  if (!state || state.busy) return;
  const item = state.navigationItems[state.navigationIndex];
  if (!item?.nomor_kwitansi) {
    showToast(
      "Info",
      "SPJ ini belum memiliki nomor kuitansi dan tidak dapat dicetak.",
    );
    return;
  }
  state.busy = true;
  renderSpjPreviewNavigation(state);
  try {
    await printKwitansi(item.id, state.previewId, state.pdfBlob);
  } finally {
    if (_spjPreviewState === state) {
      state.busy = false;
      renderSpjPreviewNavigation(state);
    }
  }
}

async function navigateSpjPreview(targetId) {
  const state = _spjPreviewState;
  if (!state || state.busy) return;
  const targetIndex = state.navigationItems.findIndex(
    (item) => Number(item.id) === Number(targetId),
  );
  if (targetIndex < 0 || targetIndex === state.navigationIndex) return;

  state.busy = true;
  renderSpjPreviewNavigation(state);
  try {
    await previewKwitansi(state.navigationItems[targetIndex].id, {
      navigationItems: state.navigationItems,
      autoPrint: state.autoPrint,
      autoPrintOnLoad: state.autoPrint,
    });
  } finally {
    if (_spjPreviewState === state) {
      state.busy = false;
      renderSpjPreviewNavigation(state);
    }
  }
}

function navigateSpjPreviewByOffset(offset) {
  const state = _spjPreviewState;
  if (!state || state.busy) return;
  const target = state.navigationItems[state.navigationIndex + offset];
  if (target) void navigateSpjPreview(target.id);
}

async function previewKwitansi(id, options = {}) {
  const navigationItems = Array.isArray(options.navigationItems)
    ? options.navigationItems.slice()
    : Array.isArray(_kwitansiList)
      ? _kwitansiList.slice()
      : [];
  let navigationIndex = navigationItems.findIndex(
    (item) => Number(item.id) === Number(id),
  );
  if (navigationIndex < 0) {
    navigationItems.push(
      _kwitansiList.find((item) => Number(item.id) === Number(id)) || { id },
    );
    navigationIndex = navigationItems.length - 1;
  }
  const initialNavigationIndex = Math.max(0, navigationIndex);
  const initialAutoPrint = options.autoPrint === true;

  showPopup(`
    <div class="popup-content spj-preview-popup">
      <div class="popup-header">
        <div>
          <h3 style="margin:0;">Preview SPJ</h3>
        </div>
        <button class="btn btn-secondary" data-keyboard-action="cancel" onclick="closePopup()">Tutup</button>
      </div>
      <div class="popup-body spj-preview-popup-body">
        <div id="spj-preview-navigation">
          ${buildSpjPreviewNavigation(navigationItems, initialNavigationIndex, initialAutoPrint, true)}
        </div>
        <div id="spj-preview-frame" class="spj-preview-frame">
          ${renderAsyncStateMarkup({
            state: "loading",
            title: "Menyiapkan preview SPJ",
            detail: "Memuat data, membuat PDF, dan menyiapkan tampilan.",
          })}
        </div>
      </div>
    </div>
  `);
  // Abaikan hasil lambat bila popup ditutup atau pengguna membuka preview lain.
  const requestId = ++_spjPreviewGeneration;

  try {
    const response = await apiFetch(`${API_BASE}/kwitansi/${id}/spj-data`);
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(
        error.detail || `Gagal memuat data SPJ (HTTP ${response.status})`,
      );
    }

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("json")) {
      throw new Error(
        `Respons backend bukan JSON (${contentType || "kosong"})`,
      );
    }
    const payload = await response.json();
    if (payload.status !== "success" || !payload.data) {
      throw new Error(
        payload.detail || "Backend tidak mengirim payload SPJ yang valid",
      );
    }

    const paper = SPJ_PAPER_SIZES[getSpjPrintSettings().paperSize];
    payload.data.paper = {
      ...(payload.data.paper || {}),
      width_mm: paper.width,
      height_mm: paper.height,
    };
    setBackendOriginGetter(() => _backendOrigin);
    const blob = await buildSpjPdf(payload.data);
    if (!(blob instanceof Blob) || blob.size === 0) {
      throw new Error("Renderer frontend menghasilkan PDF kosong");
    }
    const previewContainer = document.getElementById("spj-preview-frame");
    if (!previewContainer || requestId !== _spjPreviewGeneration) return;

    if (!window.electronAPI?.createSpjPreviewPdf) {
      throw new Error("PDF Preview bawaan hanya tersedia di aplikasi desktop.");
    }
    const previewFile = await window.electronAPI.createSpjPreviewPdf(
      await blob.arrayBuffer(),
    );
    if (!previewFile?.id || !previewFile.url) {
      throw new Error("Gagal menyiapkan file lokal untuk PDF Preview bawaan.");
    }
    if (requestId !== _spjPreviewGeneration) {
      await window.electronAPI.removeSpjPreviewPdf(previewFile.id);
      return;
    }
    const previewState = {
      previewId: previewFile.id,
      pdfUrl: previewFile.url,
      pdfBlob: blob,
      navigationItems,
      navigationIndex: initialNavigationIndex,
      autoPrint: initialAutoPrint,
      autoPrintOnLoad: options.autoPrintOnLoad === true,
      busy: true,
      pdfReady: false,
    };
    _spjPreviewState = previewState;
    renderSpjPreviewNavigation(previewState);
    previewContainer.setAttribute("aria-busy", "true");
    const nativeViewer = document.createElement("embed");
    nativeViewer.id = "spj-native-pdf-viewer";
    nativeViewer.className = "spj-native-pdf-viewer";
    nativeViewer.type = "application/pdf";
    nativeViewer.setAttribute("aria-label", `PDF Preview SPJ ${id}`);
    nativeViewer.addEventListener(
      "load",
      () => {
        if (_spjPreviewState !== previewState) return;
        nativeViewer.dataset.pdfReady = "true";
        previewState.pdfReady = true;
        previewState.busy = false;
        previewContainer.removeAttribute("aria-busy");
        previewContainer.querySelector(".sync-progress")?.remove();
        renderSpjPreviewNavigation(previewState);
        appLog("info", `previewKwitansi: PDF viewer bawaan siap id=${id}`);
        const currentItem =
          previewState.navigationItems[previewState.navigationIndex];
        const shouldAutoPrint = previewState.autoPrintOnLoad;
        previewState.autoPrintOnLoad = false;
        if (
          shouldAutoPrint &&
          previewState.autoPrint &&
          currentItem?.nomor_kwitansi
        ) {
          void printCurrentSpjPreview();
        }
      },
      { once: true },
    );
    nativeViewer.addEventListener(
      "error",
      () => {
        if (_spjPreviewState !== previewState) return;
        previewState.busy = false;
        previewContainer.removeAttribute("aria-busy");
        renderAsyncPanel(
          previewContainer,
          "error",
          "Preview SPJ gagal dimuat",
          "PDF Preview bawaan gagal memuat dokumen SPJ.",
        );
        renderSpjPreviewNavigation(previewState);
        showToast("Error!", "PDF Preview bawaan gagal memuat dokumen SPJ.");
      },
      { once: true },
    );
    previewContainer.appendChild(nativeViewer);
    nativeViewer.src = previewFile.url;
    appLog(
      "info",
      `previewKwitansi: PDF viewer bawaan disiapkan id=${id}, ukuran=${blob.size} byte`,
    );
  } catch (err) {
    if (err?.name === "RenderingCancelledException") return;
    if (requestId !== _spjPreviewGeneration) return;
    const message = err?.message || String(err);
    const previewContainer = document.getElementById("spj-preview-frame");
    if (previewContainer) {
      previewContainer.innerHTML = renderAsyncStateMarkup({
        state: "error",
        title: "Preview SPJ gagal dimuat",
        detail: message,
      });
    }
    appLog("error", `previewKwitansi: GAGAL id=${id}: ${message}`);
    showToast("Error!", `Gagal menampilkan preview SPJ: ${message}`);
  }
}

async function syncMasterKegiatanArkas() {
  if (
    typeof window.electronAPI?.readArkasActivities !== "function" ||
    typeof window.electronAPI?.readArkasActivityContexts !== "function"
  ) {
    showToast(
      "Error!",
      "Sinkron referensi ARKAS hanya tersedia di aplikasi desktop.",
    );
    return;
  }
  const syncStatus = document.getElementById("master-sync-status");
  const releaseButton = setButtonBusy(
    document.getElementById("btn-sync-master-arkas"),
    "Menyinkronkan kegiatan",
  );
  renderAsyncPanel(
    syncStatus,
    "loading",
    "Membaca referensi kegiatan ARKAS",
    "Termasuk kegiatan dari anggaran draft.",
  );
  try {
    const catalog = await window.electronAPI.readArkasActivityContexts();
    if (catalog.canceled) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    const scopeOptions = [
      ...new Map(
        (catalog.contexts || []).map((item) => [
          `${item.fiscal_year}:${item.source_fund_id}`,
          item,
        ]),
      ).values(),
    ];
    if (!scopeOptions.length) {
      renderAsyncPanel(
        syncStatus,
        "warning",
        "Konteks anggaran tidak ditemukan",
        "Tidak ada konteks ARKAS yang dapat dibaca.",
      );
      showToast(
        "Warning!",
        "Tidak ditemukan konteks anggaran ARKAS, termasuk draft.",
      );
      return;
    }
    let context = selectedArkasContext(
      "master-scope-filter",
      scopeOptions,
      false,
    );
    if (!context) {
      renderAsyncPanel(
        syncStatus,
        "loading",
        "Pilih cakupan sinkronisasi",
        "Tentukan tahun dan sumber dana.",
      );
      context = await chooseArkasContext(
        scopeOptions,
        "Pilih tahun dan sumber dana",
      );
    }
    if (!context) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    renderAsyncPanel(
      syncStatus,
      "loading",
      "Mengimpor referensi kegiatan",
      `${context.fiscal_year} • ${context.source_fund_name || "Sumber dana"}`,
    );
    const imported = await window.electronAPI.readArkasActivities({
      fiscalYear: context.fiscal_year,
      sourceFundId: context.source_fund_id,
    });
    if (imported.canceled) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    if (!imported.activities?.length) {
      renderAsyncPanel(
        syncStatus,
        "warning",
        "Referensi kegiatan tidak ditemukan",
        `Tidak ada kegiatan untuk tahun anggaran ${imported.fiscalYear}.`,
      );
      showToast(
        "Warning!",
        `Tidak ditemukan referensi kegiatan untuk tahun anggaran ${imported.fiscalYear}.`,
      );
      return;
    }

    renderAsyncPanel(
      syncStatus,
      "loading",
      "Menyimpan referensi kegiatan",
      `${imported.activities.length.toLocaleString("id-ID")} kegiatan dikirim ke database aplikasi.`,
    );
    const response = await apiFetch(`${API_BASE}/master-kegiatan/sync-arkas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: imported.activities }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(
        result.detail || "Gagal menyinkronkan referensi kegiatan.",
      );
    }
    await loadFiscalContexts();
    const scopeSelect = document.getElementById("master-scope-filter");
    if (scopeSelect) {
      const selected = fiscalContexts.find(
        (item) =>
          Number(item.fiscal_year) === Number(context.fiscal_year) &&
          String(item.source_fund_id) === String(context.source_fund_id),
      );
      if (selected) scopeSelect.value = scopeFilterValue(selected);
    }
    await loadMasterKegiatan();
    renderAsyncPanel(
      syncStatus,
      "success",
      "Sinkronisasi kegiatan selesai",
      `${result.created_count} ditambahkan, ${result.updated_count} diperbarui, ${result.unchanged_count} tetap.`,
    );
    showToast(
      "Berhasil!",
      `${result.created_count} kegiatan ditambahkan, ` +
        `${result.updated_count} diperbarui, ${result.unchanged_count} tetap. ` +
        `Referensi lokal yang tidak ada di ARKAS tidak dihapus. Data kegiatan dari anggaran draft juga disertakan.`,
    );
  } catch (error) {
    renderAsyncPanel(
      syncStatus,
      "error",
      "Sinkronisasi kegiatan gagal",
      error.message || "Gagal membaca referensi kegiatan ARKAS.",
    );
    showToast(
      "Error!",
      error.message || "Gagal membaca referensi kegiatan ARKAS.",
    );
  } finally {
    releaseButton();
  }
}

function exportMasterKegiatanExcel() {
  if (!masterKegiatanVisible.length) {
    showToast("Warning!", "Tidak ada data referensi kegiatan untuk diekspor.");
    return;
  }

  const rows = masterKegiatanVisible.map((item) => ({
    "Kode Kegiatan": item.kode_kegiatan || "",
    "Nama Kegiatan": item.nama_kegiatan || "",
    Tahun: item.fiscal_year ?? "",
    "Sumber Dana": item.source_fund_name || "Referensi lokal",
  }));
  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet["!cols"] = [{ wch: 24 }, { wch: 64 }, { wch: 12 }, { wch: 28 }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Referensi Kegiatan");
  XLSX.writeFile(
    workbook,
    `Referensi_Kegiatan_${new Date().toISOString().slice(0, 10)}.xlsx`,
  );
  showToast(
    "Berhasil!",
    `${rows.length} referensi kegiatan diekspor ke Excel.`,
  );
}

async function syncMasterBarangArkas() {
  if (
    typeof window.electronAPI?.readArkasActivityContexts !== "function" ||
    typeof window.electronAPI?.readArkasReferenceBarang !== "function"
  ) {
    showToast(
      "Error!",
      "Sinkron referensi barang ARKAS hanya tersedia di aplikasi desktop.",
    );
    return;
  }
  const syncButton = document.getElementById("btn-sync-barang-arkas");
  const syncStatus = document.getElementById("barang-sync-status");
  const releaseButton = setButtonBusy(syncButton, "Menyinkronkan barang");
  renderAsyncPanel(
    syncStatus,
    "loading",
    "Membaca database ARKAS",
    "Memuat konteks tahun dan sumber dana.",
  );
  try {
    const catalog = await window.electronAPI.readArkasActivityContexts();
    if (catalog.canceled) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    const contexts = [
      ...new Map(
        (catalog.contexts || []).map((item) => [
          `${item.fiscal_year}:${item.source_fund_id}`,
          item,
        ]),
      ).values(),
    ];
    if (!contexts.length) {
      renderAsyncPanel(
        syncStatus,
        "warning",
        "Konteks anggaran tidak ditemukan",
        "Tidak ada tahun atau sumber dana ARKAS yang tersedia.",
      );
      showToast(
        "Warning!",
        "Tidak ditemukan konteks tahun anggaran dan sumber dana di ARKAS.",
      );
      return;
    }

    renderAsyncPanel(
      syncStatus,
      "loading",
      "Menyiapkan cakupan sinkronisasi",
      `${contexts.length} konteks tahun dan sumber dana tersedia.`,
    );
    let context = selectedArkasContext("barang-scope-filter", contexts, false);
    if (!context) {
      renderAsyncPanel(
        syncStatus,
        "loading",
        "Memilih tahun dan sumber dana",
        "Pilih cakupan referensi barang yang akan dibaca.",
      );
      context = await chooseArkasContext(
        contexts,
        "Pilih tahun dan sumber dana referensi barang",
      );
    }
    if (!context) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }

    const contextLabel = `${context.fiscal_year} • ${context.source_fund_name || "Sumber dana"}`;
    renderAsyncPanel(
      syncStatus,
      "loading",
      "Membaca referensi barang aktif",
      contextLabel,
    );
    const imported = await window.electronAPI.readArkasReferenceBarang({
      fiscalYear: context.fiscal_year,
      sourceFundId: context.source_fund_id,
      sourceFundName: context.source_fund_name,
    });
    if (imported.canceled) {
      renderAsyncPanel(syncStatus, "cancelled", "Sinkronisasi dibatalkan");
      return;
    }
    if (!Array.isArray(imported.items)) {
      throw new Error("Data referensi barang dari ARKAS tidak valid.");
    }

    const importedCount = imported.items.length;
    renderAsyncPanel(
      syncStatus,
      "loading",
      "Menyimpan referensi barang",
      `${importedCount.toLocaleString("id-ID")} barang dikirim ke database aplikasi.`,
    );
    const response = await apiFetch(
      `${API_BASE}/master-barang-arkas/sync-arkas`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fiscal_year: context.fiscal_year,
          source_fund_id: context.source_fund_id,
          replace_scope: true,
          data: imported.items,
        }),
      },
    );
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.detail || "Gagal menyimpan referensi barang.");
    }
    renderAsyncPanel(
      syncStatus,
      "loading",
      "Memuat ulang daftar barang",
      `${result.total.toLocaleString("id-ID")} barang tersimpan untuk ${contextLabel}.`,
    );
    await loadMasterBarangArkas(context, true);
    const scopeSelect = document.getElementById("barang-scope-filter");
    if (scopeSelect) {
      scopeSelect.value = scopeFilterValue({ ...context, budget_id: "" });
      renderMasterBarangArkas(0);
    }
    renderAsyncPanel(
      syncStatus,
      "success",
      "Sinkronisasi selesai",
      `${result.created_count.toLocaleString("id-ID")} baru • ${result.updated_count.toLocaleString("id-ID")} diperbarui • ${result.unchanged_count.toLocaleString("id-ID")} tetap • ${result.deleted_count.toLocaleString("id-ID")} usang dihapus.`,
    );
    showToast(
      "Berhasil!",
      `${result.created_count} barang ditambahkan, ${result.updated_count} diperbarui, ` +
        `${result.unchanged_count} tetap, ${result.deleted_count} referensi lama dihapus. Data sudah disimpan di database aplikasi.`,
    );
  } catch (error) {
    renderAsyncPanel(
      syncStatus,
      "error",
      "Sinkronisasi barang gagal",
      error.message || "Terjadi kesalahan.",
    );
    showToast(
      "Error!",
      error.message || "Gagal menyinkronkan referensi barang ARKAS.",
    );
  } finally {
    releaseButton();
  }
}

function exportMasterBarangArkasExcel() {
  if (!masterBarangArkasVisible.length) {
    showToast("Warning!", "Tidak ada referensi barang untuk diekspor.");
    return;
  }
  const rows = masterBarangArkasVisible.map((item) => ({
    "Tahun Anggaran": item.fiscal_year,
    "Sumber Dana": item.source_fund_name || "",
    "Kode Rekening": item.kode_rekening || "",
    "ID Barang": item.id_barang || "",
    "Nama Barang": item.nama_barang || "",
    Satuan: item.satuan || "",
    "Harga Terendah": item.harga_terendah ?? "",
    "Harga Tertinggi": item.harga_tertinggi ?? "",
  }));
  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet["!cols"] = [
    { wch: 16 },
    { wch: 28 },
    { wch: 20 },
    { wch: 20 },
    { wch: 64 },
    { wch: 18 },
    { wch: 20 },
    { wch: 20 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Referensi Barang");
  XLSX.writeFile(
    workbook,
    `Referensi_Barang_${new Date().toISOString().slice(0, 10)}.xlsx`,
  );
  showToast("Berhasil!", `${rows.length} referensi barang diekspor ke Excel.`);
}

async function copyMasterBarangValue(button) {
  const value = button?.dataset.copyValue || "";
  if (!value) {
    showToast("Warning!", "Tidak ada nilai untuk disalin.");
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    showToast("Berhasil!", `${value} disalin.`);
  } catch (error) {
    showToast("Error!", `Gagal menyalin nilai: ${error.message || error}`);
  }
}

// Import referensi rekening belanja from Excel
async function importMasterRekeningBelanja() {
  const fileInput = document.getElementById("excelFileRekening");
  if (!fileInput || !fileInput.files.length) {
    showToast("Error!", "Pilih file Excel terlebih dahulu!");
    return;
  }

  showToast("Info", "Sedang import rekening belanja...");
  try {
    const data = await fileInput.files[0].arrayBuffer();
    const workbook = XLSX.read(data, { type: "array" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const json = XLSX.utils.sheet_to_json(sheet);

    if (!json.length) {
      showToast("Error!", "File Excel kosong atau format salah");
      return;
    }

    const masterData = json
      .map((row) => ({
        kode_rekening_belanja: String(
          row.kode_rekening_belanja ||
            row["kode_rekening_belanja"] ||
            row["kode"] ||
            "",
        ).trim(),
        nama_rekening_belanja: String(
          row.nama_rekening_belanja ||
            row["nama_rekening_belanja"] ||
            row["nama"] ||
            "",
        ).trim(),
        rekap_rekening_belanja: String(
          row.rekap_rekening_belanja || row["rekap_rekening_belanja"] || "",
        ).trim(),
        nilai_kapitalisasi_belanja:
          parseFloat(
            row.nilai_kapitalisasi_belanja ||
              row["nilai_kapitalisasi_belanja"] ||
              0,
          ) || 0,
      }))
      .filter(
        (item) => item.kode_rekening_belanja && item.nama_rekening_belanja,
      );

    const res = await apiFetch(`${API_BASE}/master-rekening-belanja/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: masterData }),
    });

    if (res.ok) {
      const result = await res.json();
      const total = result.saved_count ?? result.total ?? 0;

      showToast("Berhasil!", `Berhasil import ${total} data rekening belanja`);
      loadMasterRekeningBelanja();
    } else {
      showToast("Error!", "Gagal import data rekening belanja");
    }
  } catch (err) {
    showToast("Error!", "Error: " + err);
  }

  fileInput.value = "";
}

// Load referensi rekening belanja
async function loadMasterRekeningBelanja() {
  const container = document.getElementById("master-rekening-list");
  renderAsyncPanel(container, "loading", "Memuat rekening belanja");
  try {
    const res = await apiFetch(`${API_BASE}/master-rekening-belanja`);
    const json = await res.json();
    if (!res.ok || json.status !== "success" || !Array.isArray(json.data)) {
      throw new Error(json.detail || "Respons rekening belanja tidak valid.");
    }
    masterRekeningBelanja = json.data;
    renderMasterRekeningBelanja();
  } catch (err) {
    renderAsyncPanel(
      container,
      "error",
      "Rekening belanja gagal dimuat",
      err.message || "Periksa koneksi aplikasi, lalu coba lagi.",
    );
    showToast("Error!", "Error loading master rekening belanja: " + err);
  }
}

// render referensi rekening belanja
function renderMasterRekeningBelanja(data = null) {
  const container = document.getElementById("master-rekening-list");
  const countSpan = document.getElementById("master-rekening-count");
  if (!container) return;
  const list = data || masterRekeningBelanja;
  countSpan.innerText = list.length;

  if (list.length === 0) {
    container.innerHTML =
      "<p style='text-align:center; padding:20px;'>Belum ada data referensi rekening belanja.</p>";
    return;
  }

  let html = `
        <div class="table-scroll">
            <table>
                <thead>
                    <tr>
                        <th style="width:180px">Kode Rekening</th>
                        <th>Nama Rekening</th>
                        <th style="width:180px">Rekap</th>
                        <th style="width:140px; text-align:right">Nilai Kapitalisasi</th>
                        <th style="width:120px; text-align:center">Aksi</th>
                    </tr>
                </thead>
                <tbody>
    `;

  list.forEach((item) => {
    html += `
            <tr>
                <td><strong>${item.kode_rekening_belanja}</strong></td>
                <td>${item.nama_rekening_belanja}</td>
                <td>${item.rekap_rekening_belanja || "-"}</td>
                <td style="text-align:right">${item.nilai_kapitalisasi_belanja ? Number(item.nilai_kapitalisasi_belanja).toLocaleString("id-ID") : "-"}</td>
                <td style="text-align:center">
                    <button class="btn btn-danger btn-sm" onclick="deleteMasterRekening(${item.id})">Hapus</button>
                </td>
            </tr>
        `;
  });

  html += "</tbody></table></div>";
  container.innerHTML = html;
}

// Hapus master rekening (frontend) — akan memanggil endpoint DELETE di backend jika tersedia
// Ganti fungsi deleteMasterRekening yang lama dengan ini:
async function deleteMasterRekening(id) {
  if (
    !(await UI.confirm("Hapus rekening belanja ini?", {
      title: "Hapus Rekening Belanja",
      okText: "Hapus",
      danger: true,
    }))
  )
    return;

  try {
    const response = await apiFetch(
      `${API_BASE}/master-rekening-belanja/${id}`,
      {
        method: "DELETE",
      },
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.detail || "Gagal menghapus rekening.");
    }

    // Hapus dari array lokal masterRekeningBelanja
    masterRekeningBelanja = masterRekeningBelanja.filter(
      (item) => item.id !== id,
    );

    // Render ulang tabel Master Rekening
    renderMasterRekeningBelanja();

    showToast("Berhasil!", "Data Referensi Rekening Belanja berhasil dihapus.");
  } catch (error) {
    showToast("Gagal!", `Gagal menghapus: ${error.message}`);
  }
}

// Generate / Render Rekap Transaksi
async function generateRekapTransaksi(forceDetails = false) {
  showToast("info!", "Memproses rekap...");
  try {
    const include =
      forceDetails || document.getElementById("rekap-include-details")?.checked;
    const thp = document.getElementById("rekap-thp-select")
      ? document.getElementById("rekap-thp-select").value
      : "all";
    const scope = scopeFilterParams(
      document.getElementById("rekap-scope-filter")?.value,
    );
    const scopeLabelText =
      document.getElementById("rekap-scope-filter")?.selectedOptions?.[0]
        ?.textContent || "Semua tahun / sumber dana";
    const params = new URLSearchParams({
      details: include ? "1" : "0",
      thp,
    });
    if (scope.fiscal_year) params.set("fiscal_year", scope.fiscal_year);
    if (scope.source_fund_id) {
      params.set("source_fund_id", scope.source_fund_id);
    }
    const res = await apiFetch(`${API_BASE}/rekap-transaksi?${params}`);
    const json = await res.json();
    if (json.status !== "success")
      throw new Error(json.detail || "Gagal memproses rekap");
    rekapSpjScopeKey = JSON.stringify({ scope, thp });
    renderRekapTransaksi(json.data, include, scopeLabelText);
    showToast("Berhasil!", "Rekap selesai");
  } catch (err) {
    showToast("Error!", err.message || err);
  }
}

// 1. FUNGSI HELPER (Untuk membuat kode placeholder: "Belanja ATK" -> "BELANJA_ATK")
function getPlaceholderCode(text) {
  if (!text) return "";
  return text
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "_");
}

// 2. EDIT FUNGSI RENDER (Menambahkan Kolom Kode Template)
function renderRekapTransaksi(
  data,
  withDetails = false,
  scopeLabelText = "Semua tahun / sumber dana",
) {
  const container = document.getElementById("rekap-result");
  if (!container) return;

  if (!Array.isArray(data) || data.length === 0) {
    rekapDisplayedGroups = [];
    container.innerHTML = `<p style='text-align:center; padding:20px;'>Tidak ada data rekap untuk ${escapeSpjFormValue(scopeLabelText)}.</p>`;
    return;
  }
  rekapDisplayedGroups = data;

  let html = `
        <h4 class="rekap-scope-caption">Tahun / sumber dana: ${escapeSpjFormValue(scopeLabelText)}</h4>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:8px 0;">
            <p id="rekap-spj-selected-count" style="color:#475569;margin:0;">Belum ada uraian dipilih.</p>
            <button class="btn btn-success" onclick="exportRekapBelanjaSpjExcel()">${iconSvg("download", 15)} Ekspor ke Laporan Aset</button>
        </div>
        <div class="table-container">
            <table>
                <thead>
                    <tr>
                        <th><label style="display:flex;align-items:center;gap:8px;"><input id="rekap-spj-select-all" type="checkbox" onchange="setRekapSpjSelection(this.checked)"> Uraian Rekap</label></th>
                        <th style="width:250px; background:#eef;">Kode Template (Copy Ini)</th>
                        <th style="text-align:right">Jumlah</th>
                    </tr>
                </thead>
                <tbody>
    `;

  data.forEach((group, index) => {
    const code = getPlaceholderCode(group.rekap);
    const kwitansiIds = Array.isArray(group.kwitansi_ids)
      ? group.kwitansi_ids
      : [];

    html += `
            <tr>
                <td>
                    <label style="display:flex;align-items:center;gap:8px;">
                        <input class="rekap-spj-checkbox" type="checkbox" data-group-index="${index}" ${kwitansiIds.length ? "" : "disabled"} onchange="updateRekapSpjSelectionCount()">
                        <strong>${escapeSpjFormValue(group.rekap || "-")}</strong>
                    </label>
                    ${kwitansiIds.length ? "" : "<small style='display:block;color:#64748b;margin-left:24px;'>Tidak ada SPJ yang cocok.</small>"}
                </td>
                
                <td style="background:#f4faff;">
                    <code 
                        style="cursor:pointer; display:block; padding:4px; background:#fff; border:1px solid #ddd; font-size:11px; color:#d63384;"
                        onclick="navigator.clipboard.writeText('${code}'); showToast('Info','Kode ${code} disalin!');"
                        title="Klik untuk copy"
                    >${code}</code>
                </td>

                <td style="text-align:right">Rp ${Number(group.total_pengeluaran || 0).toLocaleString("id-ID")}</td>
            </tr>
        `;

    if (withDetails && Array.isArray(group.items) && group.items.length > 0) {
      html += `
                <tr>
                    <td colspan="3"> <div style="padding:10px; background:#fafafa; border-radius:8px; margin-top:6px;">
                            <strong>Detail:</strong>
                            <table style="width:100%; margin-top:8px; border-collapse:collapse;">
                                <thead>
                                    <tr>
                                        <th>No Bukti</th>
                                        <th>Kode Rekening</th>
                                        <th>Harga Satuan</th>
                                        <th style="text-align:right">Jumlah</th>
                                    </tr>
                                </thead>
                                <tbody>
            `;
      group.items.forEach((it) => {
        html += `
                    <tr>
                        <td>${it.no_bukti}</td>
                        <td>${it.kode_rekening}</td>
                        <td>Rp ${Number(it.harga_satuan || 0).toLocaleString("id-ID")}</td>
                        <td style="text-align:right">Rp ${Number(it.pengeluaran || 0).toLocaleString("id-ID")}</td>
                    </tr>
                `;
      });
      html += `</tbody></table></div></td></tr>`;
    }
  });

  html +=
    "</tbody></table></div><small style='display:block;margin-top:8px;color:#64748b;'>Centang uraian untuk memasukkan seluruh SPJ pada kategori tersebut ke file Excel.</small>";
  container.innerHTML = html;
  updateRekapSpjSelectionCount();
}

// 3. FUNGSI BARU: PROSES UPLOAD EXCEL
async function processTemplateExcel() {
  const fileInput = document.getElementById("template-file");
  const thpSelect = document.getElementById("rekap-thp-select");
  const scope = scopeFilterParams(
    document.getElementById("rekap-scope-filter")?.value,
  );

  if (!fileInput.files || fileInput.files.length === 0) {
    showToast("Warning", "Silakan pilih file template Excel (.xlsx) dulu.");
    return;
  }

  const formData = new FormData();
  const originalFile = fileInput.files[0]; // Simpan referensi file asli
  formData.append("file", originalFile);
  formData.append("thp", thpSelect.value);
  if (scope.fiscal_year) formData.append("fiscal_year", scope.fiscal_year);
  if (scope.source_fund_id) {
    formData.append("source_fund_id", scope.source_fund_id);
  }

  showToast("Info", "Sedang memproses Excel...");

  try {
    const res = await apiFetch(`${API_BASE}/generate-rekap-excel`, {
      method: "POST",
      body: formData,
    });

    if (!res.ok) {
      const errJson = await res.json();
      throw new Error(errJson.detail || "Gagal memproses file");
    }

    const blob = await res.blob();

    // --- LOGIC RENAME DI SINI (FRONTEND) ---
    // 1. Ambil nama asli dari input file
    const originalName = originalFile.name;

    // 2. Regex: Hapus kata template (case insensitive) dan separatornya
    // /.../gi -> g = global, i = insensitive (huruf besar/kecil dianggap sama)
    let cleanName = originalName.replace(/[_-\s]*template[_-\s]*/gi, "");

    // 3. Validasi: Jika hasil rename jadi aneh (misal cuma ".xlsx"), pakai nama default
    if (cleanName.length < 5) {
      // ".xlsx" itu 5 karakter
      cleanName = `Rekap_Hasil_${thpSelect.value}.xlsx`;
    }
    // ---------------------------------------

    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    // Gunakan nama hasil olahan JS di sini
    a.download = cleanName;

    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);

    showToast("Success", `File berhasil diunduh: ${cleanName}`);
  } catch (err) {
    console.error(err);
    showToast("Error", err.message);
  }
}

function clearRekapSpjSelection() {
  rekapSpjScopeKey = "";
  document
    .querySelectorAll("#rekap-result .rekap-spj-checkbox")
    .forEach((input) => {
      input.checked = false;
    });
  updateRekapSpjSelectionCount();
}

function setRekapSpjSelection(checked) {
  document
    .querySelectorAll("#rekap-result .rekap-spj-checkbox:not(:disabled)")
    .forEach((input) => {
      input.checked = checked;
    });
  updateRekapSpjSelectionCount();
}

function getSelectedRekapExportSelection() {
  const kwitansiIds = new Set();
  const transaksiIds = new Set();
  document
    .querySelectorAll("#rekap-result .rekap-spj-checkbox:checked")
    .forEach((input) => {
      const group = rekapDisplayedGroups[Number(input.dataset.groupIndex)];
      (group?.kwitansi_ids || []).forEach((id) => {
        const numericId = Number(id);
        if (Number.isInteger(numericId) && numericId > 0) {
          kwitansiIds.add(numericId);
        }
      });
      (group?.transaksi_ids || []).forEach((id) => {
        const numericId = Number(id);
        if (Number.isInteger(numericId) && numericId > 0) {
          transaksiIds.add(numericId);
        }
      });
    });
  return {
    kwitansi_ids: Array.from(kwitansiIds),
    transaksi_ids: Array.from(transaksiIds),
  };
}

function updateRekapSpjSelectionCount() {
  const selectedGroups = document.querySelectorAll(
    "#rekap-result .rekap-spj-checkbox:checked",
  ).length;
  const selectedCount = getSelectedRekapExportSelection().kwitansi_ids.length;
  const count = document.getElementById("rekap-spj-selected-count");
  if (count) {
    count.textContent = selectedCount
      ? `${selectedGroups} uraian dipilih, mencakup ${selectedCount} SPJ`
      : "Belum ada uraian dipilih.";
  }
  const selectAll = document.getElementById("rekap-spj-select-all");
  if (selectAll) {
    const checkboxes = document.querySelectorAll(
      "#rekap-result .rekap-spj-checkbox:not(:disabled)",
    );
    const total = checkboxes.length;
    selectAll.checked = total > 0 && selectedGroups === total;
    selectAll.indeterminate = selectedGroups > 0 && selectedGroups < total;
  }
}

async function exportRekapBelanjaSpjExcel() {
  const scope = scopeFilterParams(
    document.getElementById("rekap-scope-filter")?.value,
  );
  const thp = document.getElementById("rekap-thp-select")?.value || "all";
  if (rekapSpjScopeKey !== JSON.stringify({ scope, thp })) {
    showToast(
      "Warning!",
      "Filter rekap sudah berubah. Klik Generate Data lagi sebelum mengekspor.",
    );
    return;
  }
  const selection = getSelectedRekapExportSelection();
  const kwitansiIds = selection.kwitansi_ids;
  if (!kwitansiIds.length) {
    showToast(
      "Warning!",
      "Centang setidaknya satu uraian rekap untuk diekspor.",
    );
    return;
  }
  try {
    showToast("Info!", `Membuat Excel untuk ${kwitansiIds.length} SPJ...`);
    const response = await apiFetch(`${API_BASE}/rekap-belanja/export-excel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(selection),
    });
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.detail || "Gagal membuat Excel rekap belanja.");
    }
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const year = scopeFilterParams(
      document.getElementById("rekap-scope-filter")?.value,
    ).fiscal_year;
    link.download = `Rekap_Belanja_SPJ_${year || "Semua_Tahun"}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
    showToast(
      "Berhasil!",
      `${kwitansiIds.length} SPJ diekspor sesuai uraian dan rekening yang dipilih.`,
    );
  } catch (error) {
    showToast("Error!", error.message || "Gagal membuat Excel rekap belanja.");
  }
}

// Delete referensi kegiatan
async function deleteMasterKegiatan(kode) {
  if (
    !(await UI.confirm(`Hapus master kegiatan ${kode}?`, {
      title: "Hapus Referensi Kegiatan",
      okText: "Hapus",
      danger: true,
    }))
  )
    return;

  try {
    const res = await apiFetch(
      `${API_BASE}/master-kegiatan/${encodeURIComponent(kode)}`,
      {
        method: "DELETE",
      },
    );
    if (res.ok) {
      showToast("Berhasil!", "Data Referensi Kegiatan berhasil dihapus.");
      loadMasterKegiatan();
    }
  } catch (err) {
    showToast("Gagal!", "Error: " + err);
  }
}

// Tab switching
const TAB_TITLES = {
  identitas: "Identitas Satuan Pendidikan",
  master: "Referensi Kegiatan",
  "master-barang": "Referensi Barang",
  "draft-rkas": "Draft RKAS",
  rekening: "Rekening Belanja",
  bku: "Upload BKU",
  "data-bku": "Data BKU",
  kwitansi: "Daftar SPJ",
  pajak: "Rekap Pajak",
  rkas: "RKAS",
  rekap: "Rekap Belanja",
  update: "Pembaruan Aplikasi",
  dukung: "Dukung Kami",
};

window.switchTab = function (tab) {
  if (tab === "bku") return;

  // 1. Update State Active Tab
  activeTab = tab;
  const pt = document.getElementById("pageTitle");
  if (pt) pt.textContent = TAB_TITLES[tab] || "Aplikasi SPJ BOSP";

  // 2. UI Toggle (Button & Content)
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });

  document.querySelectorAll(".tab-content").forEach((content) => {
    // Cek ID: sesuaikan dengan HTML Anda (apakah 'tab-master' atau hanya 'master')
    // Kode asli Anda menggunakan prefix 'tab-', jadi saya pertahankan:
    content.classList.toggle("active", content.id === `tab-${tab}`);
  });

  // 2b. Sinkronkan state sidebar & judul, lalu reset pencarian utk tab non-tabel
  const searchInputPre = document.getElementById("globalSearchInput");
  if (
    searchInputPre &&
    [
      "identitas",
      "rekap",
      "pajak",
      "rkas",
      "draft-rkas",
      "bku",
      "update",
      "dukung",
    ].includes(tab)
  ) {
    searchInputPre.value = "";
  }

  // 3. LOGIC PENCARIAN GLOBAL (BARU)
  const searchInput = document.getElementById("globalSearchInput");

  if (searchInput) {
    // A. Reset isi kotak pencarian setiap pindah tab
    searchInput.value = "";

    // B. Ambil container search untuk hide/show (opsional)
    const searchContainer = searchInput.closest(".search-container");
    // C. Atur Placeholder & Render Ulang Data Asli (Reset Filter)
    switch (tab) {
      case "master":
        searchInput.placeholder = "Cari data...";
        if (searchContainer) searchContainer.classList.remove("hidden"); // Tampilkan search
        // Reset tabel ke data penuh (unfiltered)
        if (typeof renderMasterKegiatan === "function")
          renderMasterKegiatan(masterKegiatan);
        break;

      case "master-barang":
        searchInput.placeholder = "Cari referensi barang...";
        if (searchContainer) searchContainer.classList.remove("hidden");
        if (masterBarangArkasLoaded || masterBarangArkasLatestLoaded) {
          renderMasterBarangArkas(0);
        } else {
          loadMasterBarangArkas();
        }
        break;

      case "draft-rkas":
        searchInput.placeholder = "Cari kegiatan, rekening, barang...";
        if (searchContainer) searchContainer.classList.remove("hidden");
        draftRkasSearchQuery = "";
        applyDraftRkasSearch();
        loadDraftRkas();
        break;

      case "rekening":
        searchInput.placeholder = "Cari data...";
        if (searchContainer) searchContainer.classList.remove("hidden");
        if (typeof renderMasterRekeningBelanja === "function")
          renderMasterRekeningBelanja(masterRekeningBelanja);
        break;

      case "data-bku":
        searchInput.placeholder = "Cari data...";
        if (searchContainer) searchContainer.classList.remove("hidden");
        // Pastikan bkuData ada sebelum akses transaksi
        if (typeof renderBKUResult === "function") {
          renderBKUResult(bkuData ? bkuData.transaksi : []);
        }
        break;

      case "kwitansi":
        searchInput.placeholder = "Cari data...";
        if (searchContainer) searchContainer.classList.remove("hidden");
        // Pastikan fungsi renderKwitansiList ada
        if (typeof renderKwitansiList === "function" && bkuData) {
          renderKwitansiList(bkuData.kwitansi_list);
        }
        break;

      case "pajak":
        if (searchContainer) searchContainer.classList.add("hidden");
        loadRekapPajak();
        break;

      case "rkas":
        if (searchContainer) searchContainer.classList.add("hidden");
        loadRkasContexts();
        break;

      case "identitas":
        // Sembunyikan search bar di menu identitas karena tidak relevan
        if (searchContainer) searchContainer.classList.add("hidden");
        // Segarkan daftar periode identitas setiap kali menu dibuka
        if (typeof loadIdentitasPeriode === "function") loadIdentitasPeriode();
        break;

      case "rekap":
        // Sembunyikan search bar di menu pengaturan karena tidak relevan
        if (searchContainer) searchContainer.classList.add("hidden");
        break;

      case "bku":
        // Sembunyikan search bar di menu pengaturan karena tidak relevan
        if (searchContainer) searchContainer.classList.add("hidden");
        break;

      case "update":
        // Sembunyikan search bar di menu pengaturan karena tidak relevan
        if (searchContainer) searchContainer.classList.add("hidden");
        break;

      case "dukung":
        if (searchContainer) searchContainer.classList.add("hidden");
        break;

      default:
        // Default behavior untuk tab lain (misal Rekap)
        searchInput.placeholder = "Cari data...";
        if (searchContainer) searchContainer.classList.remove("hidden");
        break;
    }
  }

  // 4. Auto-load Rekap (Logic Lama Anda)
  if (tab === "rekap") {
    const includeDetails =
      document.getElementById("rekap-include-details")?.checked || false;
    if (typeof generateRekapTransaksi === "function") {
      generateRekapTransaksi(includeDetails);
    }
    // Opsional: Jika menu Rekap belum support search, sembunyikan search bar di sini:
    // if(searchInput && searchInput.parentElement) searchInput.parentElement.style.display = 'none';
  }
};

function renderDataListState(state, title, message, retryAction = "") {
  if (state === "loading") {
    return renderAsyncStateMarkup({ state, title, detail: message });
  }
  const role = state === "error" ? "alert" : "status";
  const retryButton = retryAction
    ? `<button type="button" class="btn btn-secondary btn-sm" onclick="${retryAction}">Coba lagi</button>`
    : "";
  if (state === "error") {
    return `
      <div class="data-list-state--error-panel">
        ${renderAsyncStateMarkup({ state, title, detail: message })}
        ${retryButton}
      </div>`;
  }
  return `
    <div class="data-list-state data-list-state--${state}" role="${role}">
      <strong>${escapeSpjFormValue(title)}</strong>
      <p>${escapeSpjFormValue(message)}</p>
      ${retryButton}
    </div>`;
}

//render referensi kegiatan
function renderMasterKegiatan(data = null) {
  const container = document.getElementById("master-list");
  const countSpan = document.getElementById("master-count");
  if (!container) return;
  const list = data || masterKegiatan;
  masterKegiatanVisible = list;
  countSpan.innerText = list.length;

  if (list.length === 0) {
    const hasData = masterKegiatan.length > 0;
    container.innerHTML = renderDataListState(
      "empty",
      hasData
        ? "Tidak ada kegiatan yang cocok"
        : "Belum ada referensi kegiatan",
      hasData
        ? "Ubah kata kunci atau filter tahun dan sumber dana."
        : "Klik Sinkron ARKAS di atas untuk memuat referensi kegiatan.",
    );
    return;
  }

  let html = `
        <div class="table-scroll">
            <table>
                <thead>
                    <tr>
                        <th style="width:150px">Kode Kegiatan</th>
                        <th>Nama Kegiatan</th>
                        <th>Tahun / Sumber Dana</th>
                        <th style="width:100px; text-align:center">Aksi</th>
                    </tr>
                </thead>
                <tbody>
    `;

  list.forEach((item) => {
    const scoped = item.fiscal_year != null;
    html += `
            <tr>
                <td><strong>${escapeSpjFormValue(item.kode_kegiatan)}</strong></td>
                <td>${escapeSpjFormValue(item.nama_kegiatan)}</td>
                <td>${
                  scoped
                    ? `${escapeSpjFormValue(item.fiscal_year)} • ${escapeSpjFormValue(item.source_fund_name || "Nama sumber dana tidak tersedia")}`
                    : "Referensi lokal"
                }</td>
                <td style="text-align:center">
                    <button class="btn btn-sm btn-danger" onclick="${
                      scoped
                        ? `deleteMasterKegiatanArkas(${Number(item.id)})`
                        : `deleteMasterKegiatan(${JSON.stringify(String(item.kode_kegiatan))})`
                    }">
                    Hapus
                    </button>
                </td>
            </tr>
        `;
  });

  html += "</tbody></table></div>";
  container.innerHTML = html;
}

function renderMasterBarangArkas(page = null) {
  const container = document.getElementById("barang-list");
  const countSpan = document.getElementById("barang-count");
  if (!container) return;
  if (Number.isInteger(page)) masterBarangArkasPage = page;
  const keyword = document.getElementById("globalSearchInput")?.value || "";
  const filtered = filterData(masterBarangArkas, keyword, [
    "fiscal_year",
    "source_fund_name",
    "kode_rekening",
    "id_barang",
    "nama_barang",
    "satuan",
    "harga_terendah",
    "harga_tertinggi",
  ]);
  const selectedScope = document.getElementById("barang-scope-filter")?.value;
  const scope =
    selectedScope && selectedScope !== "all"
      ? scopeFilterParams(selectedScope)
      : null;
  const list = scope
    ? filtered.filter(
        (item) =>
          Number(item.fiscal_year) === Number(scope.fiscal_year) &&
          String(item.source_fund_id) === String(scope.source_fund_id),
      )
    : filtered;
  masterBarangArkasVisible = list;
  if (countSpan) countSpan.textContent = String(list.length);

  if (list.length === 0) {
    masterBarangArkasPage = 0;
    const hasData = masterBarangArkas.length > 0;
    container.innerHTML = renderDataListState(
      "empty",
      hasData ? "Tidak ada barang yang cocok" : "Belum ada referensi barang",
      hasData
        ? "Ubah kata kunci atau filter tahun dan sumber dana."
        : "Klik Sinkron ARKAS di atas untuk memuat referensi barang.",
    );
    return;
  }

  const pageCount = Math.ceil(list.length / MASTER_BARANG_PAGE_SIZE);
  masterBarangArkasPage = Math.max(
    0,
    Math.min(masterBarangArkasPage, pageCount - 1),
  );
  const start = masterBarangArkasPage * MASTER_BARANG_PAGE_SIZE;
  const pageItems = list.slice(start, start + MASTER_BARANG_PAGE_SIZE);
  const formatPrice = (value) =>
    value === null || value === undefined ? "-" : formatRupiah(value);
  const copyButton = (value, label) => `
    <button type="button" class="btn btn-secondary btn-sm"
      data-copy-value="${escapeSpjFormValue(value)}"
      aria-label="Salin ${label}" title="Salin ${label}"
      onclick="copyMasterBarangValue(this)">
      <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="8" y="8" width="12" height="12" rx="2"></rect>
        <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"></path>
      </svg>
    </button>`;
  const rows = pageItems
    .map(
      (item) => `
        <tr>
          <td>${escapeSpjFormValue(item.fiscal_year)}</td>
          <td>${escapeSpjFormValue(item.source_fund_name || "-")}</td>
          <td style="white-space:nowrap;">${escapeSpjFormValue(item.kode_rekening || "-")} ${copyButton(item.kode_rekening, "kode rekening")}</td>
          <td style="white-space:nowrap;">${escapeSpjFormValue(item.id_barang)} ${copyButton(item.id_barang, "ID barang")}</td>
          <td>${escapeSpjFormValue(item.nama_barang)}</td>
          <td>${escapeSpjFormValue(item.satuan || "-")}</td>
          <td style="text-align:right;white-space:nowrap;">${formatPrice(item.harga_terendah)}</td>
          <td style="text-align:right;white-space:nowrap;">${formatPrice(item.harga_tertinggi)}</td>
        </tr>`,
    )
    .join("");
  container.innerHTML = `
    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Tahun Anggaran</th>
            <th>Sumber Dana</th>
            <th>Kode Rekening</th>
            <th>ID Barang</th>
            <th>Nama Barang/Jasa</th>
            <th>Satuan</th>
            <th>Harga Terendah</th>
            <th>Harga Tertinggi</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 4px;">
      <span>Menampilkan ${start + 1}-${Math.min(start + pageItems.length, list.length)} dari ${list.length.toLocaleString("id-ID")} barang</span>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn btn-secondary btn-sm" onclick="renderMasterBarangArkas(${masterBarangArkasPage - 1})" ${masterBarangArkasPage === 0 ? "disabled" : ""}>Sebelumnya</button>
        <span>Halaman ${masterBarangArkasPage + 1} / ${pageCount}</span>
        <button class="btn btn-secondary btn-sm" onclick="renderMasterBarangArkas(${masterBarangArkasPage + 1})" ${masterBarangArkasPage >= pageCount - 1 ? "disabled" : ""}>Berikutnya</button>
      </div>
    </div>`;
}

// Render functions
// Tambahkan parameter isExtractMode (default: false)
function bkuDeletionTarget(item) {
  return {
    no_bukti: String(item.no_bukti || ""),
    fiscal_year: item.fiscal_year ?? "unspecified",
    source_fund_id: item.source_fund_id || "unspecified",
    budget_id: item.budget_id || "unspecified",
  };
}

function bkuSelectionKey(item) {
  const target = bkuDeletionTarget(item);
  return JSON.stringify([
    target.no_bukti,
    target.fiscal_year,
    target.source_fund_id,
    target.budget_id,
  ]);
}

function updateBkuBulkDeleteButton(visibleRows = []) {
  const button = document.getElementById("btn-hapus-bku-terpilih");
  if (!button) return;
  button.disabled = selectedBkuRows.size === 0;
  button.textContent = selectedBkuRows.size
    ? `Hapus Terpilih (${selectedBkuRows.size})`
    : "Hapus Terpilih";

  const selectAll = document.getElementById("bku-select-all");
  if (selectAll) {
    const selectedVisible = visibleRows.filter((item) =>
      selectedBkuRows.has(bkuSelectionKey(item)),
    ).length;
    selectAll.checked =
      visibleRows.length > 0 && selectedVisible === visibleRows.length;
    selectAll.indeterminate =
      selectedVisible > 0 && selectedVisible < visibleRows.length;
  }
}

function toggleBkuSelection(checkbox) {
  const target = JSON.parse(checkbox.dataset.target || "{}");
  const key = bkuSelectionKey(target);
  if (checkbox.checked) selectedBkuRows.set(key, target);
  else selectedBkuRows.delete(key);
  renderBKUResult(bkuCurrentViewData);
}

function setBkuVisibleSelection(checked) {
  for (const item of bkuCurrentViewData) {
    const key = bkuSelectionKey(item);
    if (checked) selectedBkuRows.set(key, bkuDeletionTarget(item));
    else selectedBkuRows.delete(key);
  }
  renderBKUResult(bkuCurrentViewData);
}

function renderBKUResult(filteredData = null, isExtractMode = false) {
  const tbody = document.getElementById("bku-body");
  const btnArea = document.getElementById("bku-action-buttons");

  if (!tbody) return;

  const sourceData = filteredData || bkuData?.transaksi || [];
  bkuCurrentViewData = Array.isArray(sourceData) ? sourceData : [];
  const thp = document.getElementById("bku-thp-filter")?.value || "all";
  const month = document.getElementById("bku-month-filter")?.value || "all";
  const dataToRender = bkuCurrentViewData.filter((item) => {
    const date = parseTanggalToDate(item.tanggal);
    if (!date) return thp === "all" && month === "all";
    const rowMonth = date.getMonth() + 1;
    if (month !== "all" && rowMonth !== Number(month)) return false;
    if (thp === "1" && rowMonth > 6) return false;
    if (thp === "2" && rowMonth <= 6) return false;
    return true;
  });
  const visibleKeys = new Set(dataToRender.map(bkuSelectionKey));
  for (const key of selectedBkuRows.keys()) {
    if (!visibleKeys.has(key)) selectedBkuRows.delete(key);
  }

  if (dataToRender.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="13" style="text-align:center; padding:20px;">Tidak ada data ditemukan.</td></tr>';
    if (btnArea) btnArea.style.display = "none";
    updateBkuBulkDeleteButton();
    return;
  }

  // LOGIKA BARU: Tombol hanya muncul JIKA ada data DAN isExtractMode bernilai true
  if (isExtractMode && dataToRender.length > 0) {
    if (btnArea) btnArea.style.display = "block";
  } else {
    if (btnArea) btnArea.style.display = "none";
  }

  tbody.innerHTML = "";
  dataToRender.forEach((item) => {
    const target = bkuDeletionTarget(item);
    const selectionKey = bkuSelectionKey(item);
    const row = `
            <tr>
                <td style="text-align:center;"><input type="checkbox" aria-label="Pilih transaksi ${escapeSpjFormValue(item.no_bukti || "")}" data-selection-key="${escapeSpjFormValue(selectionKey)}" data-target="${escapeSpjFormValue(JSON.stringify(target))}" ${selectedBkuRows.has(selectionKey) ? "checked" : ""} onchange="toggleBkuSelection(this)"></td>
                <td>${escapeSpjFormValue(item.no_bukti || "-")}</td>
                <td>${escapeSpjFormValue(item.tanggal || "-")}</td>
                <td>${escapeSpjFormValue(item.kode_kegiatan || "-")}</td>
                <td>${escapeSpjFormValue(item.kode_rekening || "-")}</td>
                <td>${escapeSpjFormValue(item.uraian || "-")}</td>
                ${renderBkuShopIdentity(item)}
                <td>${escapeSpjFormValue(item.volume || 0)}</td>
                <td>${escapeSpjFormValue(item.satuan || "")}</td>
                <td>${formatCurrencyLabel(item.harga_satuan || 0)}</td>
                <td>${formatCurrencyLabel(item.pengeluaran || 0)}</td>
                <td style="text-align:center">
                    <button class="btn btn-danger btn-sm" onclick="${escapeSpjFormValue(
                      `deleteTransaksi(${JSON.stringify(String(item.no_bukti || ""))}, ${JSON.stringify(
                        {
                          fiscal_year: item.fiscal_year ?? "unspecified",
                          source_fund_id: item.source_fund_id || "unspecified",
                          budget_id: item.budget_id || "unspecified",
                        },
                      )})`,
                    )}">Hapus</button>
                </td>
                <td>${renderFiscalContext(item)}</td>
            </tr>
        `;
    tbody.insertAdjacentHTML("beforeend", row);
  });
  updateBkuBulkDeleteButton(dataToRender);
}

function formatTanggalID(value) {
  const d = parseTanggalToDate(value);
  return d ? d.toLocaleDateString("id-ID") : "-";
}

async function downloadBAST(noBukti) {
  if (!noBukti) {
    UI.warning("No bukti belum tersedia.");
    return;
  }

  const url = `${API_BASE}/kwitansi/bast/${encodeURIComponent(noBukti)}`;

  // Membuat elemen jangkar (anchor) sementara
  const link = document.createElement("a");
  link.href = url;

  // Menentukan bahwa link ini harus mendownload (bukan navigasi)
  // Nama file di sini akan dioverride oleh header dari backend
  link.setAttribute("download", `BAST-${noBukti}.pdf`);

  // Sembunyikan elemen dari dokumen
  link.style.display = "none";
  document.body.appendChild(link);

  // Jalankan perintah klik
  link.click();

  // Hapus elemen setelah selesai
  document.body.removeChild(link);
}

// --- Fungsi Render Kwitansi ---
function renderKwitansiList(list) {
  const container = document.getElementById("kwitansi-list");

  if (!Array.isArray(list)) {
    container.innerHTML =
      "<div class='alert alert-danger'>Data kwitansi tidak valid</div>";
    return;
  }

  list.sort((a, b) => {
    const dA = parseTanggalToDate(a.tanggal);
    const dB = parseTanggalToDate(b.tanggal);
    if (dA && dB && dA.getTime() !== dB.getTime()) return dA - dB;
    return (a.nomor_kwitansi || "").localeCompare(
      b.nomor_kwitansi || "",
      undefined,
      { numeric: true },
    );
  });

  let html = `
        <style>
            .table-responsive { width: 100%; overflow-x: auto; margin-top: 10px; border-radius: 8px; box-shadow: 0 2px 5px rgba(0,0,0,0.05); }
            .main-table { width: 100%; border-collapse: collapse; min-width: 1050px; background: white; }
            .main-table th { background: #f8f9fa; padding: 15px 10px; border-bottom: 2px solid #dee2e6; text-align: left; color: #495057; }
            .main-table td { padding: 12px 10px; border-bottom: 1px solid #eee; vertical-align: middle; }
            .btn-sm { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 12px; font-size: 12px; font-weight: 500; cursor: pointer; border-radius: 4px; border: 1px solid transparent; transition: 0.2s; vertical-align: middle; white-space: nowrap; line-height: 1.4; box-sizing: border-box; }
            .btn-sm:hover { opacity: 0.8; }
            
            /* Popup Styling */
            .popup-content { width: 700px; max-width: 95%; background: white; border-radius: 12px; overflow: hidden; animation: slideDown 0.3s ease-out; }
            @keyframes slideDown { from { transform: translateY(-20px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
            .popup-header { background: #f8f9fa; padding: 20px 25px; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; align-items: center; }
            .popup-body { padding: 25px; max-height: 70vh; overflow-y: auto; }
            .popup-footer { padding: 15px 25px; background: #f8f9fa; border-top: 1px solid #eee; display: flex; justify-content: flex-end; gap: 10px; }
            
            .form-group { margin-bottom: 15px; }
            .form-group label { display: block; font-size: 13px; font-weight: 600; color: #555; margin-bottom: 5px; }
            .form-control { width: 100%; padding: 10px; border: 1px solid #ddd; border-radius: 6px; box-sizing: border-box; font-size: 14px; }
            .form-control:focus { border-color: #4a90e2; outline: none; box-shadow: 0 0 0 2px rgba(74,144,226,0.2); }
            
            .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; }
            
            @media (max-width: 600px) {
                .grid-2 { grid-template-columns: 1fr; }
                .uraian-row { flex-direction: column; align-items: stretch !important; gap: 5px !important; border-bottom: 1px solid #eee; padding-bottom: 10px; }
            }
        </style>
        
        <div style="margin-bottom:20px">
            <button class="btn btn-primary" style="padding: 10px 20px; font-weight: bold;" onclick="generateKwitansi()" title="Fitur sementara dinonaktifkan" disabled>
                ${iconSvg("zap", 16)} Generate SPJ
            </button>
            <button class="btn btn-primary" style="padding: 10px 20px; font-weight: bold; margin-left:8px;" onclick="exportKwitansiListExcel()">
                ${iconSvg("download", 16)} Ekspor Excel
            </button>
            <button class="btn btn-outline-primary" style="padding: 10px 20px; font-weight: bold; margin-left:8px;" onclick="openSpjPrintSettings()">
                ${iconSvg("settings", 16)} Atur Printer &amp; Kertas
            </button>
            <button class="btn btn-success" style="padding: 10px 20px; font-weight: bold; margin-left:8px;" onclick="openSpjPrintPreview()">
                ${iconSvg("printer", 16)} Cetak SPJ
            </button>
        </div>

        <div class="table-scroll">
            <table class="main-table">
                <thead>
                    <tr>
                        <th style="width:120px">Tanggal</th>
                        <th style="width:180px">No Kwitansi</th>
                        <th>Kegiatan</th>
                        <th style="width:200px">Toko/Penerima</th>
                        <th style="width:140px">Jumlah</th>
                        <th style="width:110px; text-align:center">Status</th>
                        <th style="width:160px; text-align:center">Aksi</th>
                        <th>Keterangan</th>
                    </tr>
                </thead>
                <tbody>
    `;

  if (list.length === 0) {
    html += `<tr><td colspan="8" style="text-align:center; padding: 40px; color: #999;">Belum ada data SPJ</td></tr>`;
  } else {
    list.forEach((k) => {
      const isBlank = (val) => !val || val.toString().trim() === "";

      const needsUpdate =
        (isBlank(k.tanggal_nota) &&
          isBlank(k.nama_toko) &&
          isBlank(k.alamat_toko) &&
          isBlank(k.npwp_toko) &&
          (!Array.isArray(k.uraian) || k.uraian.length === 0)) ||
        !isSpjDetailComplete(k);

      html += `
        <tr>
            <td>${formatTanggalID(k.tanggal)}</td>
            <td>${k.nomor_kwitansi ? displayKwitansiNumber(k) : "<span style='color:orange'>DRAFT</span>"}</td>
            <td>${escapeSpjFormValue(k.nama_kegiatan)}</td>
            <td>
                <strong>${escapeSpjFormValue(k.nama_toko)}</strong>
                <small style="display:block;color:#666;">${escapeSpjFormValue(k.no_telp_toko || k.npwp_toko)}</small>
            </td>
            <td>Rp ${Number(k.jumlah).toLocaleString("id-ID")}</td>
            <td style="text-align:center; vertical-align:middle; white-space:nowrap;">
                <button class="btn-sm ${needsUpdate ? "btn-danger" : "btn-success"}" 
                    onclick="openUpdateDetailPopup(${k.id})">
                    ${needsUpdate ? iconSvg("pencil", 13) + " Lengkapi" : iconSvg("check", 13) + " Edit"}
                </button>
            </td>
<td style="text-align:center; vertical-align:middle; white-space:nowrap;">
    <button class="btn-sm btn-outline-primary" onclick="previewKwitansi(${k.id})">
        ${iconSvg("eye", 13)} Preview
    </button>
    ${
      k.nomor_kwitansi
        ? `
            <button class="btn-sm btn-outline-primary" onclick="downloadKwitansi(${k.id}, '${k.no_bukti}')">
                  ${iconSvg("package", 13)} Unduh
            </button>
          `
        : `<span style="color:#aaa; font-size:11px; font-style: italic;">Draft</span>`
    }
</td>
            <td>${renderFiscalContext(k)}</td>
        </tr>
    `;
    });
  }

  html += "</tbody></table></div>";
  container.innerHTML = html;
}

function formatCurrencyID(input) {
  let value = input.value.replace(/\D/g, "");
  if (value !== "") {
    input.value = Number(value).toLocaleString("id-ID");
  } else {
    input.value = "";
  }
}

/**
 * 1. FUNGSI VALIDASI (Wajib berada di scope global)
 * Kita daftarkan ke window agar selalu bisa dipanggil oleh oninput
 */
window.updateValidasiPengeluaran = function (el) {
  const row = el.closest("tr");
  if (!row) return;

  const volInput = row.querySelector(".edit-uraian-vol");
  const hargaInput = row.querySelector(".edit-uraian-harga");
  const pengeluaranInput = row.querySelector(".edit-uraian-pengeluaran");

  // 1. Ambil Volume (Handle string kosong jadi 0)
  const volume = parseFloat(volInput.value) || 0;

  // 2. Ambil Harga (Bersihkan format Rp: 10.000 -> 10000)
  // Pastikan replace hanya jalan jika value ada
  const hargaRaw = hargaInput.value
    ? hargaInput.value.replace(/\./g, "").replace(/,/g, ".")
    : "0";
  const harga = parseFloat(hargaRaw) || 0;

  // 3. Ambil nilai asli database yang sudah kita inject di Langkah 1
  const pengeluaranDb =
    parseFloat(pengeluaranInput.getAttribute("data-db-value")) || 0;

  // 4. Hitung
  const hasilHitungUser = volume * harga;

  // 5. Logika Validasi
  // Kita cek apakah hasil input user menyimpang dari data DB?
  const selisih = Math.abs(hasilHitungUser - pengeluaranDb);

  // Toleransi 1 rupiah untuk pembulatan desimal
  if (selisih > 1) {
    // JIKA BEDA: Merah
    pengeluaranInput.style.backgroundColor = "#fff5f5";
    pengeluaranInput.style.borderColor = "#fc8181";
    pengeluaranInput.style.color = "#c53030";
    pengeluaranInput.style.fontWeight = "bold";

    // Opsional: Tampilkan tooltip hasil hitungan user agar user sadar
    pengeluaranInput.title = `Hitungan saat ini: ${hasilHitungUser.toLocaleString("id-ID")}`;
  } else {
    // JIKA SAMA/VALID: Normal (atau hijau tipis)
    pengeluaranInput.style.backgroundColor = "#f8f9fa";
    pengeluaranInput.style.borderColor = "#e2e8f0"; // Warna border default modern
    pengeluaranInput.style.color = "#333";
    pengeluaranInput.style.fontWeight = "normal";
    pengeluaranInput.title = "Valid";
  }
};

// ===============================
// FINAL – UPLOAD FOTO BUKTI (SUDAH SINKRON BACKEND)
// Endpoint backend:
// POST /kwitansi/{id}/upload-foto
// menerima:
// - files (multiple)
// - jenis_foto (string tunggal)
// ===============================

function previewFotoKwitansi(input, kwitansiId) {
  const previewContainer = document.getElementById("preview-foto-kwitansi");
  const files = Array.from(input.files || []);

  if (!previewContainer) return;

  const existingCount = previewContainer.querySelectorAll(".foto-item").length;
  if (existingCount + files.length > 15) {
    showToast("Error!", "Maksimal upload 15 foto bukti.");
    input.value = "";
    return;
  }

  const validFiles = files.filter((f) => f.type.startsWith("image/"));
  if (validFiles.length !== files.length) {
    showToast("Error!", "Hanya file gambar yang diperbolehkan.");
    input.value = "";
    return;
  }

  const jenisFoto = document.getElementById("jenis-foto")?.value || "barang";
  const previewItems = [];
  // ===============================
  // PREVIEW SAJA (TANPA SELECT PER FOTO)
  // ===============================
  validFiles.forEach((file) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const div = document.createElement("div");
      div.className = "foto-item";
      div.innerHTML = `
                <img src="${e.target.result}"
                     style="width:100%; height:80px; object-fit:cover;">
                <span style="position:absolute; bottom:4px; left:4px; background:rgba(0,0,0,.65); color:#fff; font-size:10px; padding:2px 6px; border-radius:4px; text-transform:uppercase;">
                    ${escapeSpjFormValue(jenisFoto)}
                </span>
            `;
      previewItems.push(div);
      previewContainer.appendChild(div);
    };
    reader.readAsDataURL(file);
  });

  // ===============================
  // UPLOAD KE BACKEND (FINAL & SINKRON)
  // ===============================
  setTimeout(async () => {
    const formData = new FormData();

    // ambil jenis foto GLOBAL (1 jenis = 1 upload)
    const jenisFoto = document.getElementById("jenis-foto").value;

    validFiles.forEach((file) => {
      formData.append("files", file);
    });

    // ⬅⬅⬅ NAMA FIELD HARUS SAMA DENGAN BACKEND
    formData.append("jenis_foto", jenisFoto);

    try {
      const res = await apiFetch(
        `${API_BASE}/kwitansi/${kwitansiId}/upload-foto`,
        {
          method: "POST",
          body: formData,
        },
      );

      const result = await res.json();
      if (result.status !== "success") {
        throw new Error(result.detail || "Upload gagal");
      }

      showToast("Berhasil!", "Foto berhasil diupload");
      input.value = "";
    } catch (err) {
      previewItems.forEach((item) => item.remove());
      showToast("Error!", err.message || "Gagal upload foto");
      input.value = "";
    }
  }, 300);
}

window.generateGambarAIItem = async function (kwitansiId, rowIndex) {
  const row = document.querySelector(
    `.uraian-item-row[data-index="${rowIndex}"]`,
  );

  if (!row) {
    showToast("Error!", "Baris barang tidak ditemukan");
    return;
  }

  const namaBarang = row.querySelector(".edit-uraian-nama")?.value?.trim();
  const volume = row.querySelector(".edit-uraian-vol")?.value;
  const satuan = row.querySelector(".edit-uraian-satuan")?.value?.trim();

  if (!namaBarang) {
    showToast("Error!", "Nama barang/jasa masih kosong");
    return;
  }

  // 🔥 PROMPT FINAL (ANTI RANDOM)
  let promptText = namaBarang;

  if (volume && volume > 0) {
    promptText = `${namaBarang} sebanyak ${volume} ${satuan || "buah"}`;
  }

  let settings;
  try {
    if (!window.electronAPI?.getAiImageSettings) {
      throw new Error("Fitur penyimpanan AI aman memerlukan aplikasi desktop.");
    }
    settings = await window.electronAPI.getAiImageSettings();
    if (!settings) {
      settings = await configureAIImageProvider();
      if (!settings) return;
    }
  } catch (err) {
    showToast("Error!", err.message || "Gagal memuat pengaturan provider AI");
    return;
  }

  // Feedback visual: tombol berputar & info bahwa generate butuh waktu
  const btn = row.querySelector(".btn-generate-ai");
  const btnHtmlBackup = btn ? btn.innerHTML : null;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span style="display:inline-block;font-size:14px;">&#8635;</span> Generating...`;
  }
  showToast(
    "Info",
    "Generate gambar AI sedang diproses, bisa memakan waktu hingga 1 menit...",
  );

  try {
    const response = await window.electronAPI.generateAiImage(kwitansiId, {
      prompt_items: promptText,
      jenis_foto: "barang",
      orientation: "landscape",
    });

    if (
      response.status < 200 ||
      response.status >= 300 ||
      response.body?.status !== "success"
    ) {
      throw new Error(
        response.body?.detail || `Gagal generate AI (HTTP ${response.status})`,
      );
    }

    showToast("Sukses!", "Gambar AI berhasil dibuat & dikompres.");
    openUpdateDetailPopup(kwitansiId);
  } catch (err) {
    showToast("Error!", err.message || "Gagal generate AI");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = btnHtmlBackup;
    }
  }
};

const AI_IMAGE_PROVIDER_DEFAULTS = {
  pollinations: {
    model: "flux",
    description:
      "Pollinations memerlukan secret API key berawalan sk_ untuk generate gambar. App Key pk_ tidak dapat digunakan langsung. Pemakaian mengikuti izin model dan budget key.",
  },
  huggingface: {
    model: "black-forest-labs/FLUX.1-schnell",
    description:
      "Menggunakan Hugging Face Inference Providers/Nscale. Perlu token dengan izin Inference Providers dan dapat memerlukan kredit/billing.",
  },
  gemini: {
    model: "gemini-nano-banana-2.1",
    description:
      "Google Gemini Nano Banana 2.1. Perlu API key Google AI Studio; kuota gratis, ketersediaan model, dan biaya mengikuti akun Google Anda.",
  },
  openai: {
    model: "gpt-image-2.5-flare",
    description:
      "OpenAI Images API untuk model GPT Image. Perlu API key dan billing API tersendiri; langganan ChatGPT tidak termasuk saldo API.",
  },
  custom: {
    model: "black-forest-labs/FLUX.1-schnell",
    description:
      "Untuk endpoint HTTPS yang kompatibel dengan OpenAI Images API (request prompt/model/size dan respons data[0].b64_json). Biaya dan akses mengikuti provider Anda.",
  },
};

function createAISettingsField(labelText, control, helpText = "") {
  const field = document.createElement("div");
  field.className = "ui-dialog-input ai-provider-field";
  const label = document.createElement("label");
  label.className = "ai-provider-label";
  label.textContent = labelText;
  field.append(label, control);
  if (helpText) {
    const help = document.createElement("small");
    help.className = "ai-provider-help";
    help.textContent = helpText;
    field.appendChild(help);
  }
  return field;
}

function configureAIImageProvider() {
  return new Promise((resolve) => {
    const openDialog = (savedSettings) => {
      const overlay = document.createElement("div");
      overlay.className = "ui-dialog-overlay ui-dialog-kind-prompt";

      const dialog = document.createElement("section");
      dialog.className = "ui-dialog ai-provider-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");

      const heading = document.createElement("div");
      heading.className = "ui-dialog-head";
      const title = document.createElement("h2");
      title.className = "ui-dialog-title";
      title.textContent = "Pengaturan AI Gambar";
      heading.appendChild(title);

      const body = document.createElement("div");
      body.className = "ui-dialog-body";
      const intro = document.createElement("p");
      intro.className = "ui-dialog-message";
      intro.textContent =
        "Pilih provider untuk membuat gambar. API key disimpan terenkripsi oleh sistem operasi dan tidak dikirim kembali ke tampilan aplikasi.";
      body.appendChild(intro);

      const provider = document.createElement("select");
      provider.className = "ai-provider-control";
      [
        ["pollinations", "Pollinations — secret key sk_ diperlukan"],
        ["huggingface", "Hugging Face / Nscale — perlu token"],
        ["gemini", "Google Gemini — API key"],
        ["openai", "ChatGPT / OpenAI Images — API berbayar"],
        ["custom", "Endpoint OpenAI-compatible — kustom"],
      ].forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        provider.appendChild(option);
      });
      provider.value = savedSettings?.provider || "pollinations";

      const model = document.createElement("input");
      model.className = "ai-provider-control";
      model.type = "text";
      model.maxLength = 160;
      model.value =
        savedSettings?.model ||
        AI_IMAGE_PROVIDER_DEFAULTS[provider.value].model;
      model.placeholder = "Nama model";

      const apiKey = document.createElement("input");
      apiKey.className = "ai-provider-control";
      apiKey.type = "password";
      apiKey.autocomplete = "new-password";
      apiKey.placeholder = savedSettings?.has_api_key
        ? "API key tersimpan — kosongkan untuk tetap memakai"
        : "Secret API key";

      const endpoint = document.createElement("input");
      endpoint.className = "ai-provider-control";
      endpoint.type = "url";
      endpoint.maxLength = 1000;
      endpoint.placeholder = "https://provider.example/v1/images/generations";
      endpoint.value = savedSettings?.api_endpoint || "";

      const note = document.createElement("p");
      note.className = "ai-provider-note";
      const providerField = createAISettingsField("Provider", provider);
      const modelField = createAISettingsField("Model", model);
      const keyField = createAISettingsField("API key", apiKey);
      const endpointField = createAISettingsField(
        "URL endpoint gambar",
        endpoint,
        "Hanya HTTPS yang diizinkan, kecuali endpoint localhost.",
      );
      body.append(providerField, modelField, keyField, endpointField, note);

      const footer = document.createElement("div");
      footer.className = "ui-dialog-foot ai-provider-footer";
      const cancel = document.createElement("button");
      cancel.className = "btn btn-secondary";
      cancel.type = "button";
      cancel.textContent = "Batal";
      const save = document.createElement("button");
      save.className = "btn btn-primary";
      save.type = "button";
      save.textContent = "Simpan";
      footer.append(cancel);

      if (savedSettings) {
        const remove = document.createElement("button");
        remove.className = "btn btn-danger";
        remove.type = "button";
        remove.textContent = "Hapus";
        remove.addEventListener("click", async () => {
          if (
            !(await UI.confirm("Hapus provider dan API key AI tersimpan?", {
              title: "Hapus pengaturan AI",
              okText: "Hapus",
              danger: true,
            }))
          ) {
            return;
          }
          try {
            await window.electronAPI.clearAiImageSettings();
            finish(null);
            showToast("Berhasil!", "Pengaturan dan API key AI telah dihapus.");
          } catch (err) {
            showToast("Error!", err.message || "Gagal menghapus API key");
          }
        });
        footer.appendChild(remove);
      }
      footer.appendChild(save);

      let completed = false;
      const finish = (value) => {
        if (completed) return;
        completed = true;
        document.removeEventListener("keydown", onKey, true);
        overlay.remove();
        resolve(value);
      };

      const updateProviderFields = (previousProvider) => {
        const currentProvider = provider.value;
        endpointField.hidden = currentProvider !== "custom";
        note.textContent =
          AI_IMAGE_PROVIDER_DEFAULTS[currentProvider].description;
        keyField.querySelector(".ai-provider-label").textContent =
          currentProvider === "pollinations"
            ? "Secret API key (wajib)"
            : "API key";
        apiKey.placeholder =
          currentProvider === savedSettings?.provider &&
          savedSettings?.has_api_key
            ? "API key tersimpan — kosongkan untuk tetap memakai"
            : currentProvider === "pollinations"
              ? "Secret key Pollinations berawalan sk_"
              : "Masukkan token/API key";
        if (
          previousProvider &&
          model.value === AI_IMAGE_PROVIDER_DEFAULTS[previousProvider]?.model
        ) {
          model.value = AI_IMAGE_PROVIDER_DEFAULTS[currentProvider].model;
        }
      };

      provider.addEventListener("change", (event) => {
        const previousProvider = event.target.dataset.previous || "";
        updateProviderFields(previousProvider);
        event.target.dataset.previous = event.target.value;
      });
      provider.dataset.previous = provider.value;
      updateProviderFields("");

      save.addEventListener("click", async () => {
        const settings = {
          provider: provider.value,
          model: model.value.trim(),
          api_key: apiKey.value.trim(),
          api_endpoint:
            provider.value === "custom" ? endpoint.value.trim() : "",
        };
        if (settings.provider === "custom" && !settings.api_endpoint) {
          showToast("Error!", "URL endpoint provider kustom wajib diisi.");
          endpoint.focus();
          return;
        }
        if (
          !settings.api_key &&
          !(
            settings.provider === savedSettings?.provider &&
            savedSettings?.has_api_key
          )
        ) {
          showToast("Error!", "API key wajib diisi untuk provider ini.");
          apiKey.focus();
          return;
        }
        if (
          settings.provider === "pollinations" &&
          settings.api_key &&
          !settings.api_key.startsWith("sk_")
        ) {
          showToast(
            "Error!",
            "Pollinations memerlukan secret key berawalan sk_, bukan App Key pk_.",
          );
          apiKey.focus();
          return;
        }
        save.disabled = true;
        try {
          const stored = await window.electronAPI.saveAiImageSettings(settings);
          finish(stored);
        } catch (err) {
          showToast("Error!", err.message || "Gagal menyimpan pengaturan AI");
        } finally {
          save.disabled = false;
        }
      });

      cancel.addEventListener("click", () => finish(null));
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) finish(null);
      });
      function onKey(event) {
        if (event.key === "Escape") {
          event.preventDefault();
          finish(null);
        } else if (
          event.key === "Enter" &&
          event.target.tagName !== "TEXTAREA"
        ) {
          event.preventDefault();
          save.click();
        }
      }
      document.addEventListener("keydown", onKey, true);
      overlay.appendChild(dialog);
      dialog.append(heading, body, footer);
      document.body.appendChild(overlay);
      provider.focus();
    };

    if (
      !window.electronAPI?.getAiImageSettings ||
      !window.electronAPI?.saveAiImageSettings
    ) {
      showToast(
        "Error!",
        "Pengaturan provider AI memerlukan aplikasi desktop.",
      );
      resolve(null);
      return;
    }
    window.electronAPI
      .getAiImageSettings()
      .then(openDialog)
      .catch((err) => {
        showToast("Error!", err.message || "Gagal membaca pengaturan AI");
        resolve(null);
      });
  });
}

window.configureAIImageProvider = async function () {
  await configureAIImageProvider();
};

function escapeSpjFormValue(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}

function dateInputValue(value) {
  const text = String(value ?? "").trim();
  const isoDate = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDate) return text;
  const localDate = text.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  return localDate ? `${localDate[3]}-${localDate[2]}-${localDate[1]}` : "";
}

function renderTandaTerimaRecipientRows(data = {}, jenisBelanja) {
  const taxField = getTandaTerimaTaxField(data, jenisBelanja);
  const taxLabel = taxField === "pph23" ? "PPh 23" : "PPh 21";
  const savedRecipients =
    Array.isArray(data.penerima_list) && data.penerima_list.length
      ? data.penerima_list
      : [
          {
            nama: data.penerima_nama || "",
            jabatan: data.penerima_jabatan || "",
            nuptk: "",
            npwp: "",
            honor: "",
            pph21: "0",
          },
        ];
  const rows = savedRecipients.map((recipient) => ({
    ...recipient,
    [taxField]:
      recipient[taxField] ?? recipient[isSewa ? "pph21" : "pph23"] ?? "0",
  }));
  const columns = [
    ["nama", "Nama", "text"],
    ["jabatan", "Jabatan", "text"],
    ["nuptk", "NUPTK", "text"],
    ["npwp", "NPWP", "text"],
    ["honor", "Honor", "number"],
    [taxField, taxLabel, "number"],
  ];
  return `
    <div style="overflow-x:auto;">
      <table class="modern-table" style="min-width:920px;">
        <thead><tr>${columns.map(([, label]) => `<th>${label}</th>`).join("")}<th>Aksi</th></tr></thead>
        <tbody id="lampiran-penerima-list">
          ${rows
            .map(
              (row) => `
            <tr class="tt-penerima-row">
              ${columns
                .map(
                  ([key, label, type]) => `
                <td><input class="form-control tt-penerima-${key}" type="${type}" ${type === "number" ? 'min="0" step="1"' : ""}
                  aria-label="${label}" placeholder="${label}" value="${escapeSpjFormValue(row[key])}"
                  ${key === "nama" || key === "honor" ? "required" : ""}></td>
              `,
                )
                .join("")}
              <td><button type="button" class="btn btn-secondary" onclick="removeTandaTerimaRecipientRow(this)">Hapus</button></td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
    <button type="button" class="btn btn-secondary" style="margin-top:8px;" onclick="addTandaTerimaRecipientRow()">+ Tambah Penerima</button>
    <small style="display:block;color:#666;margin-top:6px;">Penerimaan dihitung otomatis saat PDF dibuat: Honor dikurangi ${taxLabel}.</small>
  `;
}

function collectDataLampiranForm() {
  const result = { ...(window._spjLampiranDraft || {}) };
  document
    .querySelectorAll("input[id^='lampiran-'], textarea[id^='lampiran-']")
    .forEach((input) => {
      result[input.id.slice("lampiran-".length)] = input.value;
    });
  const recipientRows = Array.from(
    document.querySelectorAll(".tt-penerima-row"),
  );
  if (recipientRows.length) {
    result.penerima_list = recipientRows.map((row, index) => {
      const savedRecipient = result.penerima_list?.[index] || {};
      const taxInput = row.querySelector(
        ".tt-penerima-pph21, .tt-penerima-pph23",
      );
      return {
        ...savedRecipient,
        nama: row.querySelector(".tt-penerima-nama").value.trim(),
        jabatan: row.querySelector(".tt-penerima-jabatan").value.trim(),
        nuptk: row.querySelector(".tt-penerima-nuptk").value.trim(),
        npwp: row.querySelector(".tt-penerima-npwp").value.trim(),
        honor: row.querySelector(".tt-penerima-honor").value,
        [taxInput.classList.contains("tt-penerima-pph23") ? "pph23" : "pph21"]:
          taxInput.value || "0",
      };
    });
  }
  return result;
}

function addTandaTerimaRecipientRow() {
  const body = document.getElementById("lampiran-penerima-list");
  if (!body) return;
  const template = body.querySelector(".tt-penerima-row");
  if (template) {
    const row = template.cloneNode(true);
    row.querySelectorAll("input").forEach((input) => {
      input.value = "";
    });
    row.querySelector(".tt-penerima-pph21, .tt-penerima-pph23").value = "0";
    body.appendChild(row);
  }
}

function removeTandaTerimaRecipientRow(button) {
  const row = button.closest(".tt-penerima-row");
  const body = document.getElementById("lampiran-penerima-list");
  if (body?.querySelectorAll(".tt-penerima-row").length === 1) {
    row.querySelectorAll("input").forEach((input) => {
      input.value = "";
    });
    row.querySelector(".tt-penerima-pph21, .tt-penerima-pph23").value = "0";
  } else {
    row?.remove();
  }
}

function renderDataLampiranForm(jenis, data = {}) {
  // Tampilkan hanya isian lampiran yang ditentukan konfigurasi jenis belanja.
  const config = JENIS_BELANJA_SPJ[jenis] || JENIS_BELANJA_SPJ.umum;
  return config.dokumen
    .map(
      (dokumen) => `
    <div class="form-section">
      <span class="form-section-title">${dokumen.label}${dokumen.optional ? " — Opsional" : ""}</span>
      ${
        dokumen.recipientTable
          ? renderTandaTerimaRecipientRows(data, jenis)
          : `
      <div class="modern-grid">
        ${dokumen.fields
          .map(([key, label, type, optional]) => {
            const value = escapeSpjFormValue(data[key]);
            const control =
              type === "textarea"
                ? `<textarea id="lampiran-${key}" class="form-control" rows="3" ${dokumen.optional || optional ? "" : "required"}>${value}</textarea>`
                : `<input id="lampiran-${key}" class="form-control" type="${type || "text"}" value="${value}" ${dokumen.optional || optional ? "" : "required"}>`;
            return `<div class="form-group"><label for="lampiran-${key}">${label}${dokumen.optional || optional ? "" : " *"}</label>${control}</div>`;
          })
          .join("")}
      </div>`
      }
    </div>
  `,
    )
    .join("");
}

function changeJenisBelanjaSpj() {
  // Simpan isian sementara, lalu sesuaikan form dan kategori foto dengan pilihan baru.
  const jenis = document.getElementById("edit-jenis-belanja")?.value || "umum";
  const data = collectDataLampiranForm();
  window._spjLampiranDraft = data;
  const forms = document.getElementById("edit-data-lampiran");
  if (forms) forms.innerHTML = renderDataLampiranForm(jenis, data);
  const photoArea = document.getElementById("drop-area-foto");
  if (photoArea) photoArea.hidden = jenis === "fotokopi";
  const photoTypes = JENIS_BELANJA_SPJ[jenis]?.foto || [];
  const photoSelect = document.getElementById("jenis-foto");
  if (photoSelect) {
    photoSelect.innerHTML = photoTypes.length
      ? photoTypes
          .map(
            (type) =>
              `<option value="${type}">${getFotoJenisLabel(type)}</option>`,
          )
          .join("")
      : '<option value="">Tidak diperlukan</option>';
    photoSelect.disabled = photoTypes.length === 0;
    const fileInput = document.getElementById("upload-foto-kwitansi");
    if (fileInput) fileInput.disabled = photoTypes.length === 0;
  }
}

function isSpjDetailComplete(item) {
  // Periksa kolom wajib, dokumen wajib, BAST bila diperlukan, dan semua foto kategori.
  const config =
    JENIS_BELANJA_SPJ[item.jenis_belanja] || JENIS_BELANJA_SPJ.umum;
  const formData = item.data_lampiran || {};
  const taxField = getTandaTerimaTaxField(formData, item.jenis_belanja);
  const fieldsComplete = config.dokumen
    .filter((dokumen) => !dokumen.optional)
    .every((dokumen) =>
      dokumen.recipientTable
        ? Array.isArray(formData.penerima_list) &&
          formData.penerima_list.length > 0 &&
          formData.penerima_list.every(
            (row) =>
              String(row.nama || "").trim() &&
              String(row.honor ?? "").trim() &&
              Number.isFinite(Number(row.honor)) &&
              Number(row.honor) >= 0 &&
              Number.isFinite(Number(row[taxField] ?? row.pph21 ?? 0)) &&
              Number(row[taxField] ?? row.pph21 ?? 0) >= 0 &&
              Number(row[taxField] ?? row.pph21 ?? 0) <= Number(row.honor),
          )
        : dokumen.fields.every(
            ([key, , , optional]) =>
              optional || String(formData[key] || "").trim(),
          ),
    );
  const bastComplete =
    !config.bast || Boolean(String(item.no_bast || "").trim());
  const availablePhotos = new Set(item.jenis_foto_tersedia || []);
  const photosComplete = config.foto.every((jenis) =>
    availablePhotos.has(jenis),
  );
  return fieldsComplete && bastComplete && photosComplete;
}

function openUpdateDetailPopup(kwitansiId) {
  apiFetch(`${API_BASE}/kwitansi/${kwitansiId}`)
    .then((res) => res.json())
    .then((k) => {
      if (k.status !== "success") throw new Error("Gagal memuat detail");

      const kw = k.data;
      const uraian = kw.uraian || [];
      const fotoBukti = kw.foto_bukti || [];
      const jenisBelanja = JENIS_BELANJA_SPJ[kw.jenis_belanja]
        ? kw.jenis_belanja
        : "umum";
      const dataLampiran =
        kw.data_lampiran && typeof kw.data_lampiran === "object"
          ? kw.data_lampiran
          : {};
      window._spjLampiranDraft = { ...dataLampiran };

      // -------------------------------
      // STYLE CSS INJECTION
      // -------------------------------
      const customStyle = `
                <style>
                    .popup-modern { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #333; }
                    .popup-header-modern { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #eee; padding-bottom: 15px; margin-bottom: 20px; }
                    .popup-header-modern h3 { margin: 0; font-size: 1.25rem; color: #2c3e50; }
                    .badge-ref { background: #eef2f7; color: #4a69bd; padding: 4px 10px; border-radius: 20px; font-size: 0.85rem; font-weight: 600; }
                    
                    .form-section { background: #f9f9f9; padding: 15px; border-radius: 8px; margin-bottom: 15px; border: 1px solid #eee; }
                    .form-section-title { font-size: 0.9rem; text-transform: uppercase; letter-spacing: 0.5px; color: #888; margin-bottom: 10px; font-weight: 700; display: block; }
                    
                    .modern-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; }
                    .form-group { margin-bottom: 12px; }
                    .form-group label { display: block; margin-bottom: 5px; font-weight: 500; font-size: 0.9rem; }
                    .form-control { width: 100%; padding: 8px 10px; border: 1px solid #ddd; border-radius: 6px; font-size: 14px; transition: border 0.2s; box-sizing: border-box; }
                    .form-control:focus { border-color: #4a69bd; outline: none; box-shadow: 0 0 0 2px rgba(74, 105, 189, 0.1); }
                    
                    /* Table Styles */
                    .table-wrapper { overflow-x: auto; border: 1px solid #e0e0e0; border-radius: 8px; box-shadow: 0 2px 5px rgba(0,0,0,0.02); }
                    .modern-table { width: 100%; border-collapse: collapse; font-size: 13px; }
                    .modern-table th { background: #f8f9fa; color: #495057; font-weight: 600; text-align: left; padding: 10px 12px; border-bottom: 2px solid #e9ecef; }
                    .modern-table td { padding: 8px; border-bottom: 1px solid #eee; vertical-align: middle; }
                    .modern-table input { border: 1px solid #e2e8f0; border-radius: 4px; padding: 6px; font-size: 13px; width: 100%; box-sizing: border-box; }
                    .modern-table input:focus { border-color: #4a69bd; }
                    .text-right { text-align: right; }
                    
                    /* Upload Area - Updated for Paste Support */
                    .upload-area { border: 2px dashed #cbd5e0; border-radius: 8px; padding: 20px; text-align: center; background: #fff; transition: 0.2s; position: relative; }
                    .upload-area:hover { border-color: #4a69bd; background: #f8fbff; }
                    .upload-area.highlight-paste { border-color: #2ecc71; background: #e8f8f5; } /* Visual cue saat paste */

                    .preview-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap: 10px; margin-top: 15px; }
                    .foto-item img { width: 100%; height: 80px; object-fit: cover; border-radius: 6px; border: 1px solid #ddd; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }

                    .popup-footer { margin-top: 25px; display: flex; justify-content: flex-end; gap: 10px; padding-top: 15px; border-top: 1px solid #eee; }
                    .btn { padding: 8px 20px; border: none; border-radius: 6px; cursor: pointer; font-weight: 500; font-size: 14px; }
                    .btn-secondary { background: #e2e6ea; color: #444; }
                    .btn-success { background: #2ecc71; color: white; }
                    .btn-success:hover { background: #27ae60; }
                    
                    /* ===== FOTO GRID + TOMBOL HAPUS ===== */
                    .foto-item { position: relative; }
                    .foto-delete-btn {
                        position: absolute; top: 4px; right: 4px; width: 22px; height: 22px;
                        border-radius: 50%; border: none; background: rgba(220, 53, 69, 0.9);
                        color: #fff; cursor: pointer;
                        padding: 0; display: flex; align-items: center; justify-content: center;
                    }
                    .foto-delete-btn:hover { background: rgba(200, 35, 51, 1); }
                    @keyframes spin { to { transform: rotate(360deg); } }
                </style>
            `;

      // -------------------------------
      // RINCIAN BARANG / JASA (TABLE)
      // -------------------------------
      let uraianHtml = `
                <div class="table-wrapper">
                    <table class="modern-table">
                        <thead>
                            <tr>
                                <th style="width: 30%;">Nama Barang / Uraian</th>
                                <th style="width: 10%;">Volume</th>
                                <th style="width: 10%;">Satuan</th>
                                <th style="width: 25%;" class="text-right">Harga Satuan</th>
                                <th style="width: 25%;" class="text-right">Total Harga</th>
                            </tr>
                        </thead>
                        <tbody>
            `;

      uraian.forEach((u, index) => {
        const volume = Math.round(u.volume || 0);
        const harga = Number(u.harga_satuan || 0);
        const pengeluaran = Number(u.pengeluaran || 0);
        const isValid = pengeluaran === volume * harga;
        const validationStyle = isValid
          ? "background-color: #f8f9fa;"
          : "background-color: #fff5f5; border-color: #fc8181; color: #c53030; font-weight:bold;";

        uraianHtml += `
                    <tr class="uraian-item-row" data-index="${index}">
                        <td><input type="text" class="edit-uraian-nama" value="${u.nama_barang || ""}" placeholder="Nama Item..."></td>
                        <td><input type="number" class="edit-uraian-vol text-center" value="${volume}" oninput="updateValidasiPengeluaran(this)"></td>
                        <td><input type="text" class="edit-uraian-satuan text-center" value="${u.satuan || ""}"></td>
                        <td>
                            <input type="text" class="edit-uraian-harga text-right"
                                   value="${harga.toLocaleString("id-ID")}"
                                   oninput="formatCurrencyID(this); updateValidasiPengeluaran(this)">
                        </td>
                        <td><div style="display:flex; gap:6px; align-items:center;">
                            <input type="text"
                                   class="edit-uraian-pengeluaran text-right"
                                   value="${pengeluaran.toLocaleString("id-ID")}"
                                   data-db-value="${pengeluaran}"
                                   style="${validationStyle}"
                                   readonly>
                            <button type="button" class="btn btn-secondary btn-generate-ai" style="padding:4px 6px; font-size:11px;"
                                    title="Generate Foto AI untuk barang ini"
                                    onclick="generateGambarAIItem(${kwitansiId}, ${index})">
                                ${iconSvg("bot", 15)}
                            </button>
                            <button type="button" class="btn btn-secondary btn-ai-settings" style="padding:4px 6px; font-size:11px;"
                                    title="Pilih provider AI dan atur API key"
                                    aria-label="Pengaturan provider AI"
                                    onclick="configureAIImageProvider()">
                                ${iconSvg("settings", 15)}
                            </button></div></td>
                    </tr>
                `;
      });

      uraianHtml += `</tbody></table></div>`;

      // -------------------------------
      // POPUP HTML CONSTRUCTION
      // -------------------------------
      const formHtml = `
                ${customStyle}
                <div class="popup-content popup-modern">
                    
                    <div class="popup-header-modern">
                        <div>
                            <h3>Update Transaksi</h3>
                            <small style="color:#888;">Edit detail kelengkapan kwitansi</small>
                        </div>
                        <span class="badge-ref">#${kw.nomor_kwitansi || "Draft"}</span>
                    </div>

                    <div class="popup-body">

                        <div class="form-section">
                            <span class="form-section-title">Jenis Belanja</span>
                            <div class="form-group">
                                <label for="edit-jenis-belanja">Pilih jenis belanja</label>
                                <select id="edit-jenis-belanja" class="form-control" onchange="changeJenisBelanjaSpj()">
                                    ${Object.entries(JENIS_BELANJA_SPJ)
                                      .map(
                                        ([key, config]) =>
                                          `<option value="${key}" ${key === jenisBelanja ? "selected" : ""}>${config.label}</option>`,
                                      )
                                      .join("")}
                                </select>
                            </div>
                        </div>

                        <div class="form-section">
                            <span class="form-section-title">Informasi Kegiatan</span>
                            <div class="form-group">
                                <label>Nama Kegiatan</label>
                                <input id="edit-nama-kegiatan" class="form-control" value="${kw.nama_kegiatan || ""}" placeholder="Masukkan nama kegiatan...">
                            </div>

                            <div class="modern-grid">
                                <div class="form-group">
                                    <label>Nomor BAST</label>
                                    <input id="edit-no-bast" class="form-control" value="${kw.no_bast || ""}">
                                </div>
                                <div class="form-group">
                                    <label>Tanggal Nota</label>
                                    <input type="date" id="edit-tanggal-nota" class="form-control" value="${dateInputValue(kw.tanggal_nota)}">
                                </div>
                            </div>
                        </div>

                        <div id="edit-data-lampiran">
                            ${renderDataLampiranForm(jenisBelanja, dataLampiran)}
                        </div>

                        <div class="form-section">
                            <span class="form-section-title">Data Toko / Penerima</span>
                            <div class="form-group">
                                <label>Nama Toko / Penerima</label>
                                <input id="edit-nama-toko" class="form-control" value="${escapeSpjFormValue(kw.nama_toko)}">
                            </div>

                            <div class="modern-grid">
                                <div class="form-group">
                                    <label>NPWP / NIK</label>
                                    <input id="edit-npwp-toko" class="form-control" value="${escapeSpjFormValue(kw.npwp_toko)}">
                                </div>
                                <div class="form-group">
                                    <label>Alamat Toko</label>
                                    <input id="edit-alamat-toko" class="form-control" value="${escapeSpjFormValue(kw.alamat_toko)}">
                                </div>
                                <div class="form-group">
                                    <label>No. Telepon</label>
                                    <input id="edit-no-telp-toko" class="form-control" value="${escapeSpjFormValue(kw.no_telp_toko)}">
                                </div>
                                <div class="form-group">
                                    <label>No. Nota</label>
                                    <input id="edit-no-nota" class="form-control" value="${escapeSpjFormValue(kw.no_nota)}">
                                </div>
                            </div>
                        </div>

                        <div style="margin-top:20px; margin-bottom: 25px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                                <label style="font-weight:700; font-size:1rem;">${iconSvg("package", 17)} Rincian Barang/Jasa</label>
                            </div>
                            ${uraianHtml}
                        </div>

                        <div class="upload-area" id="drop-area-foto">
                            <label style="font-weight:600; display:block; margin-bottom:8px;">
                                ${iconSvg("camera", 15)} Foto Bukti / Dokumentasi
                            </label>
                            <small style="color:#666; display:block; margin-bottom:10px;">
                                Upload manual, <b>Paste (Ctrl+V)</b>, atau generate dari AI. (Max 15)
                            </small>

                            <select id="jenis-foto" class="form-control"
                                    style="max-width:220px; margin:10px auto;">
                                ${(JENIS_BELANJA_SPJ[jenisBelanja].foto.length
                                  ? JENIS_BELANJA_SPJ[jenisBelanja].foto
                                  : ["kegiatan"]
                                )
                                  .map(
                                    (type) =>
                                      `<option value="${type}">${getFotoJenisLabel(type)}</option>`,
                                  )
                                  .join("")}
                            </select>

                            <input type="file"
                                   id="upload-foto-kwitansi"
                                   class="form-control"
                                   style="max-width:300px; margin:0 auto 12px;"
                                   multiple
                                   accept="image/*" 
                                   onchange="previewFotoKwitansi(this, ${kwitansiId})">
                                   
                            <div id="preview-foto-kwitansi" class="preview-grid"></div>
                        </div>

                        <div class="popup-footer">
                            <button class="btn btn-secondary" data-keyboard-action="cancel" onclick="closePopup()">Batal</button>
                            <button class="btn btn-success" data-keyboard-action="save" onclick="saveUpdateDetail(${kwitansiId})">
                                ${iconSvg("save", 15)} Simpan Perubahan
                            </button>
                        </div>
                    </div>
                </div>
            `;

      // --- EKSEKUSI POPUP ---
      showPopup(formHtml);

      // ==========================================
      // LOGIKA BARU: HANDLE PASTE (CTRL+V) IMAGE
      // ==========================================
      setTimeout(() => {
        changeJenisBelanjaSpj();
        const uploadInput = document.getElementById("upload-foto-kwitansi");
        const uploadArea = document.getElementById("drop-area-foto");

        if (uploadInput && uploadArea) {
          // Handler agar user bisa klik area box untuk upload
          uploadArea.addEventListener("click", (e) => {
            // Cegah loop jika user klik langsung di input file atau select
            if (e.target !== uploadInput && e.target.id !== "jenis-foto") {
              uploadInput.click();
            }
          });

          // Handler Global Paste untuk jendela ini
          // Menggunakan event handler yang otomatis terhapus saat popup tertutup (secara UI)
          // karena elemen-nya hilang.
          const pasteHandler = function (event) {
            // Cek apakah input masih ada di dokumen (popup masih buka)
            if (!document.body.contains(uploadInput) || uploadInput.disabled)
              return;

            const items = (
              event.clipboardData || event.originalEvent.clipboardData
            ).items;
            let blob = null;

            // Cari item yang berupa gambar
            for (let i = 0; i < items.length; i++) {
              if (items[i].type.indexOf("image") === 0) {
                blob = items[i].getAsFile();
                break;
              }
            }

            if (blob) {
              // Efek Visual
              uploadArea.classList.add("highlight-paste");
              setTimeout(
                () => uploadArea.classList.remove("highlight-paste"),
                500,
              );

              // Buat container file baru
              const dataTransfer = new DataTransfer();

              // Beri nama file unik
              const ext = blob.type.split("/")[1];
              const file = new File(
                [blob],
                `pasted_image_${Date.now()}.${ext}`,
                { type: blob.type },
              );

              dataTransfer.items.add(file);
              uploadInput.files = dataTransfer.files;

              // Trigger fungsi preview bawaan
              // Memanggil onchange secara manual
              if (uploadInput.onchange) {
                uploadInput.dispatchEvent(new Event("change"));
              }

              if (typeof showToast === "function") {
                showToast("Sukses", "Foto dari clipboard berhasil ditempel!");
              }
            }
          };

          // Pasang listener pada window agar user tidak perlu fokus ke input
          window.addEventListener("paste", pasteHandler, { once: false });
        }
      }, 500); // Delay sedikit memastikan elemen render

      // -------------------------------
      // RENDER FOTO DARI DATABASE
      // -------------------------------
      const preview = document.getElementById("preview-foto-kwitansi");
      if (preview) preview.innerHTML = "";

      let daftarFoto = [];

      // ===============================
      // NORMALISASI FOTO BUKTI
      // ===============================
      if (fotoBukti) {
        // ... (Logic normalisasi sama seperti kode asli Anda) ...
        if (typeof fotoBukti === "object" && !Array.isArray(fotoBukti)) {
          Object.keys(fotoBukti).forEach((jenis) => {
            if (Array.isArray(fotoBukti[jenis])) {
              fotoBukti[jenis].forEach((f) => {
                if (typeof f === "string") {
                  daftarFoto.push({ path: f, jenis });
                } else {
                  daftarFoto.push({ path: f.path, jenis: f.jenis || jenis });
                }
              });
            }
          });
        } else if (Array.isArray(fotoBukti)) {
          fotoBukti.forEach((f) => {
            if (typeof f === "string") {
              daftarFoto.push({ path: f, jenis: "barang" });
            } else {
              daftarFoto.push({ path: f.path, jenis: f.jenis || "barang" });
            }
          });
        } else if (typeof fotoBukti === "string") {
          try {
            const parsed = JSON.parse(fotoBukti);
            parsed.forEach((f) => {
              if (typeof f === "string") {
                daftarFoto.push({ path: f, jenis: "barang" });
              } else {
                daftarFoto.push({ path: f.path, jenis: f.jenis || "barang" });
              }
            });
          } catch {
            fotoBukti.split(",").forEach((f) => {
              daftarFoto.push({
                path: f.replace(/[\[\]"]/g, ""),
                jenis: "barang",
              });
            });
          }
        }
      }

      // ===============================
      // RENDER FOTO
      // ===============================
      const serverRoot = getServerRoot(); // origin child_process dinamis (bukan port statis)

      if (daftarFoto.length > 0) {
        daftarFoto.forEach((foto, index) => {
          if (!foto.path) return;
          const fullUrl = `${serverRoot}/${foto.path}`;
          const div = document.createElement("div");
          div.className = "foto-item";
          div.innerHTML = `
                        <button class="foto-delete-btn" title="Hapus foto"
                            onclick="event.stopPropagation(); deleteExistingFoto(${kwitansiId}, ${index})">
                            ${iconSvg("x", 12)}
                        </button>
                        <span style="position:absolute; bottom:4px; left:4px; background:rgba(0,0,0,.65); color:#fff; font-size:10px; padding:2px 6px; border-radius:4px; text-transform:uppercase;">
                            ${escapeSpjFormValue(getFotoJenisLabel(foto.jenis))}
                        </span>
                        <img src="${fullUrl}" style="width:100%; height:80px; object-fit:cover; cursor:pointer;" onclick="window.open('${fullUrl}', '_blank')">
                    `;
          preview.appendChild(div);
        });
      } else {
        preview.innerHTML = `
                    <p style="grid-column:1/-1; color:#bbb; font-size:12px; text-align:center;">
                        Tidak ada foto tersimpan
                    </p>
                `;
      }
    })
    .catch((err) => showToast("Error!", err.message));
}

// --- Manual BKU Form ---
async function openManualBKUForm() {
  // Alur: muat referensi master, tampilkan formulir dengan pola popup SPJ, lalu siapkan baris dan foto.
  if (!Array.isArray(masterKegiatan) || masterKegiatan.length === 0)
    await loadMasterKegiatan();
  if (
    !Array.isArray(masterRekeningBelanja) ||
    masterRekeningBelanja.length === 0
  )
    await loadMasterRekeningBelanja();

  const kegiatanOptionsDatalist = (masterKegiatan || [])
    .map(
      (k) =>
        `<option value="${escapeSpjFormValue(k.kode_kegiatan)} - ${escapeSpjFormValue(k.nama_kegiatan)}"></option>`,
    )
    .join("");
  const rekeningOptionsDatalist = (masterRekeningBelanja || [])
    .map(
      (r) =>
        `<option value="${escapeSpjFormValue(r.kode_rekening_belanja)} - ${escapeSpjFormValue(r.nama_rekening_belanja)}"></option>`,
    )
    .join("");

  // expose arrays for parsing / resolving user input
  window._manualMasterKegiatan = masterKegiatan || [];
  window._manualMasterRekening = masterRekeningBelanja || [];

  const customStyle = `
        <style>
            .manual-popup { width: min(1200px, 96vw); max-width: 96vw; }
            .manual-popup.popup-modern { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #333; }
            .manual-popup .popup-header-modern { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #eee; padding: 16px 0; margin: 0 22px 4px; }
            .manual-popup .popup-header-modern h3 { margin: 0; font-size: 1.25rem; color: #2c3e50; }
            .manual-popup .popup-body { padding: 18px 22px; }
            .manual-popup .form-section { margin-bottom: 15px; }
            .manual-popup .form-section-title { font-size: 0.9rem; text-transform: uppercase; letter-spacing: 0.5px; color: #888; margin-bottom: 10px; font-weight: 700; display: block; }
            .manual-popup .form-group { margin-bottom: 12px; }
            .manual-popup .form-group label { display: block; margin-bottom: 5px; font-weight: 500; font-size: 0.9rem; }
            .manual-popup .form-control { padding: 8px 10px; border: 1px solid #ddd; border-radius: 6px; font-size: 14px; box-sizing: border-box; }
            .manual-popup .upload-area { border: 2px dashed #cbd5e0; border-radius: 8px; padding: 20px; text-align: center; background: #fff; transition: 0.2s; position: relative; }
            .manual-popup .upload-area:hover { border-color: #4a69bd; background: #f8fbff; }
            .manual-popup .upload-area.highlight-paste { border-color: #2ecc71; background: #e8f8f5; }
            .manual-popup .foto-delete-btn { position: absolute; top: 4px; right: 4px; width: 22px; height: 22px; border-radius: 50%; border: none; background: rgba(220, 53, 69, 0.9); color: #fff; cursor: pointer; padding: 0; display: flex; align-items: center; justify-content: center; }
            @media (max-width: 700px) {
                .manual-popup .modern-grid { grid-template-columns: 1fr; }
                .manual-popup .popup-body { padding: 14px; }
                .manual-popup .popup-header-modern { margin: 0 14px 4px; }
            }
        </style>
    `;

  const formHtml = `
        ${customStyle}
        <div class="popup-content popup-modern manual-popup">
            <div class="popup-header-modern">
                <div>
                    <h3>Tambah Data BKU Manual</h3>
                    <small style="color:#888;">Lengkapi informasi transaksi dan rincian belanja.</small>
                </div>
                <span class="badge-ref">BKU Manual</span>
            </div>

            <div class="popup-body">
                <div class="form-section">
                    <span class="form-section-title">Informasi Transaksi</span>
                    <div class="modern-grid">
                    <div class="form-group">
                        <label>No Bukti <span style="color:#dc3545">*</span></label>
                        <input id="manual-no-bukti" class="form-control" required>
                    </div>
                    <div class="form-group">
                        <label>Tanggal Kwitansi</label>
                        <input id="manual-tanggal" type="date" class="form-control">
                    </div>
                    <div class="form-group">
                        <label>Tanggal Nota</label>
                        <input id="manual-tanggal-nota" type="date" class="form-control">
                    </div>
                    <div class="form-group">
                        <label>No BAST</label>
                        <input id="manual-no-bast" class="form-control">
                    </div>
                    <div class="form-group">
                        <label>Nama Kegiatan</label>
                        <input id="manual-kode-kegiatan" class="form-control" placeholder="Ketik kode atau nama..." list="manual-kegiatan-list" autocomplete="off">
                        <datalist id="manual-kegiatan-list">
                            <option value="">-- Pilih Kegiatan --</option>
                            ${kegiatanOptionsDatalist}
                        </datalist>
                    </div>
                    </div>
                </div>

                <div class="form-section">
                    <span class="form-section-title">Data Penyedia / Toko</span>
                    <div class="modern-grid">
                        <div class="form-group">
                            <label>Nama Toko</label>
                            <input id="manual-nama-toko" class="form-control">
                        </div>
                        <div class="form-group">
                            <label>NPWP</label>
                            <input id="manual-npwp" class="form-control">
                        </div>
                        <div class="form-group" style="grid-column:1 / -1;">
                            <label>Alamat</label>
                            <input id="manual-alamat" class="form-control">
                        </div>
                    </div>
                </div>

                <div class="form-section">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom:10px;">
                        <span class="form-section-title" style="margin:0;">Rincian Belanja</span>
                        <button type="button" class="btn btn-secondary" onclick="addManualUraianRow()" style="padding:6px 12px;">
                            ＋ Tambah Baris
                        </button>
                    </div>
                    <small style="display:block; color:#667085; margin-bottom:10px;">Kode rekening dapat ditentukan secara terpisah untuk setiap baris belanja.</small>
                    <datalist id="manual-rekening-list">
                        <option value="">-- Pilih Rekening --</option>
                        ${rekeningOptionsDatalist}
                    </datalist>
                    <div class="table-wrapper" style="max-height:420px; overflow:auto;">
                    <table id="manual-uraian-table" class="modern-table">
                        <thead style="position:sticky; top:0; z-index:1;">
                            <tr>
                                <th style="min-width:220px;">Nama Barang / Jasa</th>
                                <th style="min-width:160px;">Kode Rekening Belanja</th>
                                <th style="min-width:80px; text-align:center;">Volume</th>
                                <th style="min-width:80px; text-align:center;">Satuan</th>
                                <th style="min-width:120px; text-align:right;">Harga</th>
                                <th style="min-width:140px; text-align:right;">Total</th>
                                <th style="min-width:50px; text-align:center;">#</th>
                            </tr>
                        </thead>
                        <tbody></tbody>
                    </table>
                    </div>

                <div style="display:flex; justify-content:flex-end; margin-top:8px; margin-bottom:6px;">
                    <div style="font-weight:700; font-size:1rem;">
                        Sub Total: <span id="manual-uraian-subtotal">Rp 0</span>
                    </div>
                </div>
                </div>

                <div class="form-section">
                    <span class="form-section-title">Dokumentasi &amp; Bukti</span>
                    <div class="upload-area" id="manual-drop-area">
                    <label style="font-weight:600; display:block; margin-bottom:5px;">
                        ${iconSvg("camera", 15)} Foto Bukti / Dokumentasi
                    </label>
                    <small style="color:#666; display:block; margin-bottom:12px;">
                        Klik untuk upload, atau <b>Paste (Ctrl+V)</b> gambar di sini. (Max 15)
                    </small>

                    <div style="display:flex; justify-content:center; gap:10px; margin-bottom:10px;">
                        <div style="width: 200px;">
                            <select id="manual-jenis-foto" class="form-control" style="text-align:center;">
                                <option value="barang">Barang</option>
                                <option value="kegiatan">Kegiatan</option>
                                <option value="sebelum">Sebelum</option>
                                <option value="proses">Proses</option>
                                <option value="sesudah">Sesudah</option>
                            </select>
                        </div>
                    </div>

                    <input type="file" 
                           id="manual-bku-foto" 
                           accept="image/*" 
                           multiple 
                           class="form-control" 
                           style="max-width:300px; margin:0 auto;"
                           onchange="handleManualBKUPhotos(this)">
                    
                    <div id="manual-bku-counter" style="font-size:11px; color:#888; margin-top:4px; font-style:italic; display:none;">Maksimal 15 foto.</div>
                    
                    <div id="manual-bku-preview" class="preview-grid"></div>
                    </div>
                </div>
            </div>

            <div class="popup-footer">
                <button class="btn btn-secondary" data-keyboard-action="cancel" onclick="closePopup()">Batal</button>
                <button class="btn btn-success" data-keyboard-action="save" onclick="saveManualBKU()">
                    ${iconSvg("save", 15)} Simpan Data
                </button>
            </div>
        </div>
    `;

  showPopup(formHtml);

  // Reset draft foto dan buat satu baris rincian awal.
  window.manualBKUFiles = [];
  // Reset jika sebelumnya ada sisa
  if (window.renderManualBKUPreview) window.renderManualBKUPreview();

  // ==========================================
  // LOGIKA BARU: HANDLE PASTE (CTRL+V) IMAGE
  // ==========================================
  setTimeout(() => {
    const uploadInput = document.getElementById("manual-bku-foto");
    const uploadArea = document.getElementById("manual-drop-area");

    if (uploadInput && uploadArea) {
      // Klik area kotak untuk trigger upload
      uploadArea.addEventListener("click", (e) => {
        // Jangan trigger jika yang diklik adalah input itu sendiri atau select atau tombol hapus
        if (
          e.target !== uploadInput &&
          e.target.id !== "manual-jenis-foto" &&
          !e.target.classList.contains("foto-delete-btn")
        ) {
          uploadInput.click();
        }
      });

      // Handler Global Paste untuk jendela ini
      const pasteHandler = function (event) {
        // Cek apakah input masih ada di dokumen (popup masih buka)
        if (!document.body.contains(uploadInput)) return;

        const items = (event.clipboardData || event.originalEvent.clipboardData)
          .items;
        let blob = null;

        // Cari item yang berupa gambar
        for (let i = 0; i < items.length; i++) {
          if (items[i].type.indexOf("image") === 0) {
            blob = items[i].getAsFile();
            break;
          }
        }

        if (blob) {
          // Efek Visual
          uploadArea.classList.add("highlight-paste");
          setTimeout(() => uploadArea.classList.remove("highlight-paste"), 500);

          // Buat container file baru
          const dataTransfer = new DataTransfer();

          // Beri nama file unik
          const ext = blob.type.split("/")[1];
          const file = new File([blob], `pasted_manual_${Date.now()}.${ext}`, {
            type: blob.type,
          });

          dataTransfer.items.add(file);
          uploadInput.files = dataTransfer.files;

          // Trigger fungsi preview bawaan (handleManualBKUPhotos)
          if (uploadInput.onchange) {
            uploadInput.dispatchEvent(new Event("change"));
          }

          if (typeof showToast === "function") {
            showToast("Sukses", "Foto dari clipboard berhasil ditempel!");
          }
        }
      };

      // Pasang listener pada window
      window.addEventListener("paste", pasteHandler, { once: false });
    }

    // Normalisasi kode kegiatan dan kode rekening pada tiap baris setelah input selesai.
    try {
      const kegInput = document.getElementById("manual-kode-kegiatan");
      if (kegInput) {
        kegInput.addEventListener(
          "blur",
          () =>
            window.resolveManualKegiatanInput &&
            window.resolveManualKegiatanInput(),
        );
        kegInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter")
            window.resolveManualKegiatanInput &&
              window.resolveManualKegiatanInput();
        });
      }
    } catch (e) {
      showToast("Error!", `Gagal menyiapkan validasi kode: ${e.message}`);
    }
  }, 100);

  // add initial row
  addManualUraianRow();
}

function addManualUraianRow() {
  // Alur: buat input rincian, pasang datalist rekening, lalu hitung total awal baris.
  const tbody = document.querySelector("#manual-uraian-table tbody");
  if (!tbody) return;

  const row = document.createElement("tr");
  row.className = "manual-uraian-row";

  row.innerHTML = `
        <td style="padding: 8px 5px;">
            <input class="form-control manual-uraian-nama" 
                   placeholder="Nama barang / uraian">
        </td>
        <td style="padding: 8px 5px;">
            <input class="form-control manual-uraian-kode-rekening"
                   placeholder="Ketik kode atau nama..."
                   list="manual-rekening-list"
                   autocomplete="off">
        </td>
        <td style="padding: 8px 5px;">
            <input type="number" 
                   class="form-control manual-uraian-volume" 
                   value="1" 
                   oninput="updateManualUraianTotal(this)">
        </td>
        <td style="padding: 8px 5px;">
            <input class="form-control manual-uraian-satuan" 
                   placeholder="satuan">
        </td>
        <td style="padding: 8px 5px;">
            <input class="form-control manual-uraian-harga" 
                   placeholder="0" 
                   oninput="formatCurrencyID(this); updateManualUraianTotal(this)">
        </td>
        <td style="padding: 8px 5px;">
            <input class="form-control manual-uraian-pengeluaran" 
                   placeholder="0" 
                   readonly 
                   data-db-value="0">
        </td>
        <td style="padding: 8px 5px; text-align:center; vertical-align: middle;">
            <button class="btn btn-sm btn-outline-danger" 
                    onclick="deleteManualUraianRow(this)"
                    style="border-radius: 50%; width: 28px; height: 28px; padding: 0; line-height: 26px; display: inline-flex; align-items: center; justify-content: center;">
                ${iconSvg("x", 14)}
            </button>
        </td>
    `;

  tbody.appendChild(row);
  const accountCodeInput = row.querySelector(".manual-uraian-kode-rekening");
  accountCodeInput.addEventListener("blur", () =>
    resolveManualRekeningRowInput(accountCodeInput),
  );
  accountCodeInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      resolveManualRekeningRowInput(accountCodeInput);
    }
  });

  // Inisialisasi hitungan (agar 0 atau 1 langsung terformat)
  try {
    updateManualUraianTotal(row.querySelector(".manual-uraian-volume"));
    updateManualUraianSubtotal();
  } catch (e) {
    /* ignore */
  }
}

// Compute and set pengeluaran = volume * harga (formatted).
window.updateManualUraianTotal = function (el) {
  const row = el ? el.closest("tr") : null;
  if (!row) return;

  const volInput = row.querySelector(".manual-uraian-volume");
  const hargaInput = row.querySelector(".manual-uraian-harga");
  const pengeluaranInput = row.querySelector(".manual-uraian-pengeluaran");

  const volume = parseFloat(volInput.value) || 0;
  // Hapus titik ribuan sebelum kalkulasi
  const hargaRaw = hargaInput.value
    ? hargaInput.value.toString().replace(/\./g, "").replace(/,/g, ".")
    : "0";
  const harga = parseFloat(hargaRaw) || 0;
  const total = volume * harga;

  // Format hasil ke Rupiah (1.000.000)
  pengeluaranInput.value = Number(total).toLocaleString("id-ID");
  pengeluaranInput.setAttribute("data-db-value", total);

  // Update subtotal whenever a row changes
  if (window.updateManualUraianSubtotal) window.updateManualUraianSubtotal();
};

// Calculate subtotal for all uraian rows and show formatted value
window.updateManualUraianSubtotal = function () {
  const rows = document.querySelectorAll(".manual-uraian-row");
  let sum = 0;
  rows.forEach((r) => {
    const input = r.querySelector(".manual-uraian-pengeluaran");
    if (!input) return;
    const dbVal = parseFloat(input.getAttribute("data-db-value"));
    if (!isNaN(dbVal)) {
      sum += dbVal;
    } else {
      const raw = (input.value || "0")
        .toString()
        .replace(/\./g, "")
        .replace(/,/g, ".");
      sum += parseFloat(raw) || 0;
    }
  });
  const el = document.getElementById("manual-uraian-subtotal");
  if (el && window.formatCurrencyLabel)
    el.textContent = window.formatCurrencyLabel(sum);
};

window.deleteManualUraianRow = function (btn) {
  const tr = btn.closest("tr");
  if (tr) tr.remove();
  if (window.updateManualUraianSubtotal) window.updateManualUraianSubtotal();
};

// Helper: parse input value into kode (supports "CODE - Name", code, name, partial matches)
function parseManualKode(inputId, listArray) {
  try {
    if (!inputId || !listArray || !Array.isArray(listArray)) return "";
    const el = document.getElementById(inputId);
    if (!el) return "";
    return parseManualKodeValue(el.value, listArray);
  } catch (e) {
    return "";
  }
}

function parseManualKodeValue(value, listArray) {
  // Alur: tentukan kolom master, lalu cocokkan kode/nama persis atau parsial.
  if (!Array.isArray(listArray)) return "";
  const normalizedValue = String(value || "").trim();
  if (!normalizedValue) return "";
  const kodeKey =
    listArray[0] && listArray[0].kode_kegiatan
      ? "kode_kegiatan"
      : "kode_rekening_belanja";
  const nameKey =
    listArray[0] && listArray[0].nama_kegiatan
      ? "nama_kegiatan"
      : "nama_rekening_belanja";
  const lowerValue = normalizedValue.toLowerCase();
  if (normalizedValue.includes(" - ")) {
    const enteredCode = normalizedValue.split(" - ")[0].trim();
    const exactCode = listArray.find(
      (item) =>
        String(item[kodeKey] || "").toLowerCase() === enteredCode.toLowerCase(),
    );
    return exactCode ? exactCode[kodeKey] : "";
  }
  const exactCode = listArray.find(
    (item) => String(item[kodeKey] || "").toLowerCase() === lowerValue,
  );
  if (exactCode) return exactCode[kodeKey];
  const exactName = listArray.find(
    (item) => String(item[nameKey] || "").toLowerCase() === lowerValue,
  );
  if (exactName) return exactName[kodeKey];
  const partialMatch = listArray.find(
    (item) =>
      String(item[kodeKey] || "")
        .toLowerCase()
        .includes(lowerValue) ||
      String(item[nameKey] || "")
        .toLowerCase()
        .includes(lowerValue),
  );
  return partialMatch ? partialMatch[kodeKey] : "";
}

// Auto-resolve and normalize input to "CODE - Name" when possible
window.resolveManualKegiatanInput = function () {
  // Alur: cocokkan input kegiatan ke master, lalu tampilkan kembali kode beserta nama resminya.
  const el = document.getElementById("manual-kode-kegiatan");
  if (!el) return;
  const kode = parseManualKode(
    "manual-kode-kegiatan",
    window._manualMasterKegiatan,
  );
  if (!kode) return;
  const found = (window._manualMasterKegiatan || []).find(
    (k) => k.kode_kegiatan === kode,
  );
  if (found) el.value = `${found.kode_kegiatan} - ${found.nama_kegiatan}`;
};

function resolveManualRekeningRowInput(accountCodeInput) {
  // Alur: cocokkan kode/nama dengan master, lalu simpan label standar agar mudah diverifikasi.
  if (!accountCodeInput) return;
  const accountCode = parseManualKodeValue(
    accountCodeInput.value,
    window._manualMasterRekening,
  );
  const matchingAccount = (window._manualMasterRekening || []).find(
    (rekening) => rekening.kode_rekening_belanja === accountCode,
  );
  if (matchingAccount) {
    accountCodeInput.value = `${matchingAccount.kode_rekening_belanja} - ${matchingAccount.nama_rekening_belanja}`;
  }
}

async function saveManualBKU() {
  // Alur: validasi header dan setiap kode rekening, susun payload rincian, kirim multipart, lalu refresh tampilan.
  try {
    const receiptNumber = document
      .getElementById("manual-no-bukti")
      .value.trim();
    if (!receiptNumber) {
      showToast("Error!", "No Bukti wajib diisi");
      return;
    }

    const kode_kegiatan = parseManualKode(
      "manual-kode-kegiatan",
      window._manualMasterKegiatan,
    );
    const tanggal = document.getElementById("manual-tanggal").value || "";
    const tanggal_nota =
      document.getElementById("manual-tanggal-nota").value || "";
    const no_bast = document.getElementById("manual-no-bast").value || "";
    const nama_toko = document.getElementById("manual-nama-toko").value || "";
    const npwp = document.getElementById("manual-npwp").value || "";
    const alamat = document.getElementById("manual-alamat").value || "";
    const jenis_foto =
      document.getElementById("manual-jenis-foto").value || "barang";

    const detailRows = Array.from(
      document.querySelectorAll(".manual-uraian-row"),
    );
    const parsedDetails = detailRows
      .map((r) => {
        const nama = r.querySelector(".manual-uraian-nama").value || "";
        const accountCodeInput = r.querySelector(
          ".manual-uraian-kode-rekening",
        );
        const accountCodeText = accountCodeInput.value.trim();
        const accountCode = parseManualKodeValue(
          accountCodeText,
          window._manualMasterRekening,
        );
        const vol =
          parseFloat(r.querySelector(".manual-uraian-volume").value) || 0;
        const satuan = r.querySelector(".manual-uraian-satuan").value || "";
        const hargaRaw = r.querySelector(".manual-uraian-harga").value || "0";
        const harga =
          parseFloat(
            hargaRaw.toString().replace(/\./g, "").replace(/,/g, "."),
          ) || 0;
        const pengeluaran =
          parseFloat(
            (r.querySelector(".manual-uraian-pengeluaran").value || "0")
              .toString()
              .replace(/\./g, "")
              .replace(/,/g, "."),
          ) || 0;
        return {
          detail: {
            nama_barang: nama,
            kode_rekening: accountCode,
            volume: vol,
            satuan: satuan,
            harga_satuan: harga,
            pengeluaran: pengeluaran,
          },
          isAccountCodeInvalid: Boolean(accountCodeText && !accountCode),
        };
      })
      .filter(({ detail }) => detail.nama_barang || detail.pengeluaran > 0);

    const rowWithInvalidAccountCode = parsedDetails.find(
      (item) => item.isAccountCodeInvalid,
    );
    if (rowWithInvalidAccountCode) {
      showToast(
        "Error!",
        "Kode rekening pada rincian belanja tidak ditemukan di master. Pilih kode atau nama rekening dari daftar.",
      );
      return;
    }

    const uraian = parsedDetails.map(({ detail }) => detail);
    if (uraian.length === 0) {
      showToast("Error!", "Tambahkan minimal satu uraian belanja");
      return;
    }

    const formData = new FormData();
    formData.append("no_bukti", receiptNumber);
    formData.append("kode_kegiatan", kode_kegiatan);
    formData.append("tanggal", tanggal);
    formData.append("tanggal_nota", tanggal_nota);
    formData.append("no_bast", no_bast);
    formData.append("nama_toko", nama_toko);
    formData.append("npwp_toko", npwp);
    formData.append("alamat_toko", alamat);
    formData.append("uraian_json", JSON.stringify(uraian));
    formData.append("jenis_foto", jenis_foto);

    // Attach photos: prefer in-memory buffer (user can remove previews) else fallback to file input
    if (window.manualBKUFiles && window.manualBKUFiles.length > 0) {
      window.manualBKUFiles.forEach((f) => formData.append("files", f));
    } else {
      const fotoInput = document.getElementById("manual-bku-foto");
      if (fotoInput && fotoInput.files && fotoInput.files.length > 0) {
        Array.from(fotoInput.files).forEach((f) => formData.append("files", f));
      }
    }

    showToast("info!", "Menyimpan data...");
    const res = await apiFetch(`${API_BASE}/kwitansi/manual`, {
      method: "POST",
      body: formData,
    });
    const json = await res.json();
    if (json.status !== "success") {
      showToast("Error!", json.detail || "Gagal menyimpan");
      return;
    }

    showToast("Berhasil!", json.message || "Data berhasil disimpan");
    closePopup();
    loadKwitansiList();
    loadDataBKU();
  } catch (err) {
    showToast("Error!", err.message || "Terjadi kesalahan");
  }
}

// ==========================================
// 1. HANDLE PHOTO INPUT (FIXED)
// ==========================================
window.handleManualBKUPhotos = function (input) {
  // Pastikan array global ada
  if (!window.manualBKUFiles) window.manualBKUFiles = [];

  // Ambil elemen select untuk jenis foto (PENTING: Ambil value saat upload)
  const jenisSelect = document.getElementById("manual-jenis-foto");
  const currentJenis = jenisSelect ? jenisSelect.value : "barang";

  const files = Array.from(input.files || []);

  for (const f of files) {
    // 1. Validasi Tipe File
    if (!f.type.startsWith("image/")) {
      if (typeof showToast === "function")
        showToast("Error!", "Hanya file gambar yang diperbolehkan");
      continue;
    }

    // 2. Validasi Jumlah Maksimal
    if (window.manualBKUFiles.length >= 15) {
      if (typeof showToast === "function")
        showToast("Error!", "Maksimal 15 foto");
      break;
    }

    // 3. PUSH OBJECT LENGKAP (BUKAN HANYA FILE)
    // Kita simpan url blob di sini agar konsisten
    window.manualBKUFiles.push({
      file: f, // File asli untuk diupload nanti
      jenis: currentJenis, // Jenis foto (barang/kegiatan/dll)
      previewUrl: URL.createObjectURL(f), // URL untuk preview di <img>
    });
  }

  // Reset input agar user bisa memilih file yang sama jika perlu
  try {
    input.value = "";
  } catch (e) {
    /* ignore */
  }

  // Render tampilan
  if (window.renderManualBKUPreview) window.renderManualBKUPreview();
};

// ==========================================
// 2. RENDER PREVIEW (MATCHING DATA STRUCTURE)
// ==========================================
window.renderManualBKUPreview = function () {
  const container = document.getElementById("manual-bku-preview");
  const counter = document.getElementById("manual-bku-counter");

  if (!container) return;
  container.innerHTML = "";

  const listFoto = window.manualBKUFiles || [];

  listFoto.forEach((item, idx) => {
    // item sekarang adalah object {file, jenis, previewUrl}
    const url = item.previewUrl;
    const jenisLabel = item.jenis || "barang";

    const div = document.createElement("div");
    div.className = "foto-item";

    // Inject HTML
    div.innerHTML = `
            <button class="foto-delete-btn" 
                type="button"
                onclick="event.stopPropagation(); deleteManualBKUPhoto(${idx})"
                title="Hapus Foto">
                ${iconSvg("x", 12)}
            </button>

            <span style="
                position:absolute;
                bottom:4px;
                left:4px;
                background:rgba(0,0,0,.65);
                color:#fff;
                font-size:10px;
                padding:2px 6px;
                border-radius:4px;
                text-transform:uppercase;">
                ${jenisLabel}
            </span>

            <img src="${url}" 
                 style="width:100%; height:80px; object-fit:cover; border-radius:6px; border:1px solid #ddd; cursor:pointer;" 
                 onclick="window.open('${url}', '_blank')">
        `;

    container.appendChild(div);
  });

  // Update Counter Text
  if (counter) {
    counter.style.display = "block";
    counter.innerHTML =
      listFoto.length > 0
        ? `${listFoto.length} / 15 foto terpilih`
        : `Maksimal 15 foto.`;

    counter.style.color = listFoto.length >= 15 ? "red" : "#888";
  }
};

// ==========================================
// 3. DELETE PHOTO (CLEANUP MEMORY)
// ==========================================
window.deleteManualBKUPhoto = function (index) {
  if (!window.manualBKUFiles) return;

  // Hapus URL Blob dari memory browser agar tidak memory leak
  const item = window.manualBKUFiles[index];
  if (item && item.previewUrl) {
    URL.revokeObjectURL(item.previewUrl);
  }

  // Hapus dari array
  window.manualBKUFiles.splice(index, 1);

  // Render ulang
  if (window.renderManualBKUPreview) window.renderManualBKUPreview();
};

async function deleteExistingFoto(kwitansiId, index) {
  try {
    const response = await apiFetch(
      `${API_BASE}/kwitansi/${kwitansiId}/foto/${index}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("token")}`, // jika pakai auth
        },
      },
    );

    const result = await response.json();

    if (result.status === "success") {
      UI.success("Foto berhasil dihapus");
      // Refresh data popup atau hapus elemen dari DOM
      // Cara termudah: panggil ulang fungsi detail untuk refresh tampilan
      openUpdateDetailPopup(kwitansiId);
    } else {
      showToast("Gagal", "Gagal menghapus foto: " + result.message);
    }
  } catch (error) {
    showToast(
      "Gagal!",
      "Terjadi kesalahan sistem saat menghapus foto. " + error,
    );
  }
}

// --- Fungsi Save Update Detail (dengan upload foto bukti) ---
async function saveUpdateDetail(kwitansiId) {
  // Validasi detail dan lampiran, simpan formulir, lalu unggah foto yang dipilih.
  try {
    // ===============================
    // 1. Ambil data uraian
    // ===============================
    const uraianRows = document.querySelectorAll(".uraian-item-row");
    const uraianData = Array.from(uraianRows).map((row) => {
      const hargaRaw = row.querySelector(".edit-uraian-harga").value || "0";
      const hargaClean = hargaRaw.replace(/\./g, "");
      const volRaw = row.querySelector(".edit-uraian-vol").value || "0";

      return {
        nama_barang: row.querySelector(".edit-uraian-nama").value,
        volume: Math.round(parseFloat(volRaw) || 0),
        satuan: row.querySelector(".edit-uraian-satuan").value,
        harga_satuan: parseInt(hargaClean) || 0,
      };
    });

    // ===============================
    // 2. Payload utama (JSON)
    // ===============================
    const dataLampiran = collectDataLampiranForm();
    const jenisBelanja = document.getElementById("edit-jenis-belanja").value;
    const taxField = getTandaTerimaTaxField(dataLampiran, jenisBelanja);
    if (
      JENIS_BELANJA_SPJ[jenisBelanja]?.dokumen.some(
        (dokumen) => dokumen.recipientTable,
      )
    ) {
      const recipients = dataLampiran.penerima_list || [];
      if (
        !recipients.length ||
        recipients.some(
          (recipient) =>
            !recipient.nama ||
            recipient.honor === "" ||
            !Number.isFinite(Number(recipient.honor)) ||
            Number(recipient.honor) < 0 ||
            !Number.isFinite(
              Number(recipient[taxField] ?? recipient.pph21 ?? 0),
            ) ||
            Number(recipient[taxField] ?? recipient.pph21 ?? 0) < 0 ||
            Number(recipient[taxField] ?? recipient.pph21 ?? 0) >
              Number(recipient.honor),
        )
      ) {
        const taxLabel = jenisBelanja === "sewa" ? "PPh 23" : "PPh 21";
        throw new Error(
          `Isi nama dan honor setiap penerima. ${taxLabel} tidak boleh melebihi honor.`,
        );
      }
    }
    if (jenisBelanja === "jasa_tukang") {
      const start = new Date(`${dataLampiran.hadir_tanggal_awal}T00:00:00Z`);
      const end = new Date(`${dataLampiran.hadir_tanggal_akhir}T00:00:00Z`);
      const totalDays = Math.floor((end - start) / 86400000) + 1;
      if (
        !dataLampiran.hadir_tanggal_awal ||
        !dataLampiran.hadir_tanggal_akhir ||
        Number.isNaN(start.getTime()) ||
        Number.isNaN(end.getTime()) ||
        start > end ||
        totalDays > 366
      ) {
        throw new Error(
          "Tanggal awal dan akhir kegiatan harus valid, berurutan, dan maksimal 366 hari.",
        );
      }
    }

    const payload = {
      nama_kegiatan: document.getElementById("edit-nama-kegiatan").value,
      no_bast: document.getElementById("edit-no-bast").value,
      tanggal_nota: document.getElementById("edit-tanggal-nota").value,
      nama_toko: document.getElementById("edit-nama-toko").value,
      npwp_toko: document.getElementById("edit-npwp-toko").value,
      alamat_toko: document.getElementById("edit-alamat-toko").value,
      no_telp_toko: document.getElementById("edit-no-telp-toko").value,
      no_nota: document.getElementById("edit-no-nota").value,
      uraian: uraianData,
      jenis_belanja: jenisBelanja,
      data_lampiran: dataLampiran,
    };

    // ===============================
    // 3. Simpan detail kwitansi
    // ===============================
    const res = await apiFetch(
      `${API_BASE}/kwitansi/${kwitansiId}/update-detail`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );

    const result = await res.json();
    if (!res.ok || result.status !== "success") {
      const message =
        result.detail || `Gagal update detail (HTTP ${res.status})`;
      appLog(
        "error",
        `saveUpdateDetail: gagal kwitansi=${kwitansiId}, HTTP ${res.status}: ${message}`,
      );
      throw new Error(message);
    }

    // ===============================
    // 4. Upload foto bukti (jika ada)
    // ===============================
    const fotoInput = document.getElementById("foto-bukti-input");
    if (fotoInput && fotoInput.files.length > 0) {
      if (fotoInput.files.length > 15) {
        throw new Error("Maksimal upload 15 foto bukti");
      }

      const formData = new FormData();
      Array.from(fotoInput.files).forEach((file) => {
        formData.append("files", file);
      });

      const uploadRes = await apiFetch(
        `${API_BASE}/kwitansi/${kwitansiId}/upload-foto`,
        {
          method: "POST",
          body: formData,
        },
      );

      const uploadResult = await uploadRes.json();
      if (uploadResult.status !== "success") {
        throw new Error(uploadResult.detail || "Gagal upload foto bukti");
      }
    }

    // ===============================
    // 5. Selesai
    // ===============================
    closePopup();
    showToast("Berhasil!", "Data transaksi & foto bukti berhasil diperbarui");
    loadKwitansiList();
  } catch (err) {
    showToast("Error!", err.message || "Terjadi kesalahan");
  }
}

function showPopup(html) {
  disposeSpjPreview();
  let overlay = document.getElementById("popup-overlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "popup-overlay";
    overlay.style =
      "position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.7); display:flex; align-items:center; justify-content:center; z-index:9999; backdrop-filter: blur(4px);";
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = html;
  overlay.classList.toggle(
    "spj-preview-overlay",
    overlay.querySelector(".spj-preview-popup") !== null,
  );
  overlay.style.display = "flex";
}

function closePopup() {
  disposeSpjPreview();
  const overlay = document.getElementById("popup-overlay");
  if (overlay) {
    overlay.style.display = "none";
    overlay.classList.remove("spj-preview-overlay");
    overlay.innerHTML = "";
  }
}

function handlePopupFormShortcuts(event) {
  if (
    event.defaultPrevented ||
    (event.key !== "Enter" && event.key !== "Escape") ||
    document.querySelector(".ui-dialog-overlay")
  ) {
    return;
  }
  const target = event.target;
  if (!(target instanceof Element)) return;

  const popup = document.getElementById("popup-overlay");
  if (popup && popup.style.display !== "none") {
    if (event.key === "Escape") {
      event.preventDefault();
      const cancel = popup.querySelector('[data-keyboard-action="cancel"]');
      if (cancel) cancel.click();
      else closePopup();
      return;
    }
    if (
      popup.contains(target) &&
      (target.closest(
        "textarea, select, [contenteditable='true'], button, a",
      ) ||
        (target instanceof HTMLInputElement &&
          [
            "button",
            "submit",
            "reset",
            "file",
            "checkbox",
            "radio",
            "image",
          ].includes(target.type)))
    ) {
      return;
    }
    const save = popup.querySelector(
      '[data-keyboard-action="save"]:not(:disabled)',
    );
    if (save) {
      event.preventDefault();
      save.click();
    }
    return;
  }

  const form = target.closest("form");
  if (!form) return;
  if (event.key === "Escape") {
    const cancel = form.querySelector('[data-keyboard-action="cancel"]');
    if (cancel) {
      event.preventDefault();
      cancel.click();
    }
    return;
  }
  if (
    target.closest("textarea, select, [contenteditable='true'], button, a") ||
    (target instanceof HTMLInputElement &&
      [
        "button",
        "submit",
        "reset",
        "file",
        "checkbox",
        "radio",
        "image",
      ].includes(target.type))
  ) {
    return;
  }
  event.preventDefault();
  form.requestSubmit();
}

document.addEventListener("keydown", handlePopupFormShortcuts, true);

// UNTUK TAMPILAN TABEL (Label)
function formatCurrencyLabel(amount) {
  if (amount === null || amount === undefined || isNaN(amount)) {
    return "Rp 0";
  }
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 0,
  }).format(amount);
}

// UNTUK INPUT SAAT DIKETIK (Real-time)
function formatCurrencyInput(input) {
  let value = input.value.replace(/\D/g, "");
  if (value === "") {
    input.value = "";
    return;
  }
  input.value = Number(value).toLocaleString("id-ID");
}

window.formatCurrencyLabel = formatCurrencyLabel;
window.formatCurrencyInput = formatCurrencyInput;

async function loadDataBKU() {
  const tbody = document.getElementById("bku-body");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td class="loading-table-cell" colspan="13">${renderAsyncStateMarkup({
    state: "loading",
    title: "Memuat data BKU",
    detail: "Mengambil transaksi sesuai filter.",
  })}</td></tr>`;

  try {
    const query = scopeQueryString(
      document.getElementById("bku-scope-filter")?.value,
    );
    const response = await apiFetch(
      `${API_BASE}/transaksi${query ? `?${query}` : ""}`,
    );
    const result = await response.json();

      if (
        !response.ok ||
        result.status !== "success" ||
        !Array.isArray(result.data)
      ) {
        throw new Error(result.detail || "Respons data BKU tidak valid.");
      }
      const transactions = result.data;

    // SIMPAN KE VARIABEL GLOBAL bkuData UNTUK PENCARIAN
    bkuData = {
      transaksi: transactions,
      kwitansi_list: bkuData?.kwitansi_list || [],
    };

    renderBKUResult(transactions);
  } catch (error) {
    showToast("Gagal!", error);
    tbody.innerHTML = `<tr><td class="loading-table-cell" colspan="13">${renderAsyncStateMarkup({
      state: "error",
      title: "Data BKU gagal dimuat",
      detail: error.message || "Gagal terhubung ke database.",
    })}</td></tr>`;
  }
}

async function deleteTransaksi(no_bukti, scope = {}) {
  if (
    !(await UI.confirm(
      `Apakah Anda yakin ingin menghapus transaksi dengan No Bukti: ${no_bukti}? Data yang dihapus tidak dapat dikembalikan.`,
      { title: "Hapus Transaksi", okText: "Hapus", danger: true },
    ))
  ) {
    return;
  }

  try {
    // Panggil endpoint DELETE ke backend
    const params = new URLSearchParams({
      fiscal_year: String(scope.fiscal_year ?? "unspecified"),
      source_fund_id: String(scope.source_fund_id || "unspecified"),
      budget_id: String(scope.budget_id || "unspecified"),
    });
    const response = await apiFetch(
      `${API_BASE}/transaksi/${encodeURIComponent(no_bukti)}?${params}`,
      {
        method: "DELETE",
      },
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.detail || "Gagal menghapus transaksi di server.");
    }
    // Jika bkuData null/kosong, blok ini dilewati tanpa error dan tanpa warning.
    if (typeof loadDataBKU() === "function") {
      loadDataBKU();
    }

    // 2. Update tabel Draft SPJ/Kwitansi (agar sinkron)
    if (typeof loadKwitansiList === "function") {
      loadKwitansiList();
    }
    await loadRekapPajak();

    // 3. Tampilkan Notifikasi Sukses Saja
    showToast("Berhasil!", "Data BKU dan Draft SPJ terkait berhasil dihapus.");
  } catch (error) {
    showToast("Gagal!", `Gagal menghapus: ${error.message}`);
  }
}

async function deleteSelectedTransaksi() {
  const targets = [...selectedBkuRows.values()];
  if (!targets.length) return;

  if (
    !(await UI.confirm(
      `Hapus ${targets.length} data BKU terpilih beserta Draft SPJ terkait? Data yang dihapus tidak dapat dikembalikan.`,
      { title: "Hapus Data BKU Terpilih", okText: "Hapus", danger: true },
    ))
  ) {
    return;
  }

  const button = document.getElementById("btn-hapus-bku-terpilih");
  if (button) button.disabled = true;
  let deleted = 0;
  const failures = [];

  for (const target of targets) {
    try {
      const params = new URLSearchParams({
        fiscal_year: String(target.fiscal_year),
        source_fund_id: String(target.source_fund_id),
        budget_id: String(target.budget_id),
      });
      const response = await apiFetch(
        `${API_BASE}/transaksi/${encodeURIComponent(target.no_bukti)}?${params}`,
        { method: "DELETE" },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.detail || "Gagal menghapus data BKU.");
      }
      selectedBkuRows.delete(bkuSelectionKey(target));
      deleted++;
    } catch (error) {
      failures.push({ no_bukti: target.no_bukti, message: error.message });
    }
  }

  await loadDataBKU();
  await loadKwitansiList();
  await loadRekapPajak();

  if (failures.length) {
    showToast(
      "Sebagian Data Gagal Dihapus",
      `${deleted} berhasil dihapus. ${failures.length} gagal: ${failures
        .map((item) => `${item.no_bukti} (${item.message})`)
        .join("; ")}`,
    );
    return;
  }
  showToast("Berhasil!", `${deleted} data BKU terpilih berhasil dihapus.`);
}

// Tampilkan/sembunyikan placeholder pada kotak preview logo
function syncLogoPlaceholder(img) {
  const box = img?.closest(".logo-preview-box");
  if (!box) return;
  const ph = box.querySelector(".logo-preview-placeholder");
  const hasSrc =
    img && img.src && img.src !== "#" && img.style.display !== "none";
  if (ph) ph.style.display = hasSrc ? "none" : "flex";
}

function previewImage(input, previewId) {
  const preview = document.getElementById(previewId);
  if (!preview) return;
  if (input.files && input.files[0]) {
    const reader = new FileReader();
    reader.onload = function (e) {
      preview.src = e.target.result;
      preview.style.display = "block";
      syncLogoPlaceholder(preview);
    };
    reader.readAsDataURL(input.files[0]);
  } else {
    preview.src = "#";
    preview.style.display = "none";
    syncLogoPlaceholder(preview);
  }
}

// Buka gambar logo penuh di jendela baru (untuk memeriksa detail resolusi tinggi)
function openLogoFull(previewId) {
  const img = document.getElementById(previewId);
  if (!img || !img.src || img.src === "#" || img.style.display === "none")
    return;
  const w = window.open("", "_blank");
  if (w) {
    w.document.write(
      `<title>Pratinjau Logo</title><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#f1f5f9;"><img src="${img.src}" style="max-width:92vw;max-height:92vh;object-fit:contain;"></body>`,
    );
  }
  const preview = document.getElementById(previewId);
  if (input.files && input.files[0]) {
    const reader = new FileReader();
    reader.onload = function (e) {
      preview.src = e.target.result;
      preview.style.display = "block";
    };
    reader.readAsDataURL(input.files[0]);
  } else {
    preview.src = "#";
    preview.style.display = "none";
  }
}

// Fungsi Simpan Data (POST ke Backend)
// BUG v1.2.4 lanjutan: UI lama "Kop Surat / Pemda" (elemen kop-1, kop-2,
// kop-alamat, logo-pemda, logo-sekolah, tempat_surat) sudah DIHAPUS dan
// digabung ke form Identitas Periode (idn-*). Fungsi ini masih membaca
// elemen lama secara langsung — `document.getElementById("kop-1").value`
// melempar TypeError "Cannot set properties of null" begitu dipanggil, dan
// `logo-pemda`/`logo-sekolah` pun tidak ada lagi di DOM. Karena itu seluruh
// akses elemen kini diberi penjaga null; bila form lama memang tidak ada di
// halaman, penyimpanan ditolak dengan pesan jelas (bukan crash senyap), dan
// pemakai diarahkan memakai menu Identitas Periode.
async function saveDataPemda() {
  const elNamaPemda = document.getElementById("kop-1");
  const elNamaSekolah = document.getElementById("kop-2");
  const elAlamat = document.getElementById("kop-alamat");

  // Form lama tidak ada di UI saat ini → jangan lanjut (mencegah crash).
  if (!elNamaPemda || !elNamaSekolah || !elAlamat) {
    appLog(
      "error",
      "saveDataPemda: elemen form Kop/Pemda lama (kop-1/kop-2/kop-alamat) tidak ditemukan di DOM — gunakan form Identitas Periode (idn-*).",
    );
    showToast(
      "Perhatian!",
      "Form Kop/Pemda lama sudah digabung ke menu Identitas Periode. Simpan identitas lewat form tersebut.",
    );
    return;
  }

  const formData = new FormData();

  // Ambil nilai teks
  formData.append("nama_pemda", elNamaPemda.value);
  formData.append("nama_sekolah", elNamaSekolah.value);
  formData.append("alamat_sekolah", elAlamat.value);
  formData.append(
    "tempat_surat",
    document.getElementById("tempat_surat")?.value || "",
  );

  // Ambil file logo (input lama opsional — tidak ada di UI baru)
  const filePemda = document.getElementById("logo-pemda")?.files?.[0];
  const fileSekolah = document.getElementById("logo-sekolah")?.files?.[0];

  if (filePemda) formData.append("logo_pemda", filePemda);
  if (fileSekolah) formData.append("logo_sekolah", fileSekolah);

  try {
    const response = await apiFetch(`${API_BASE}/save-pemda`, {
      method: "POST",
      body: formData,
      // Jangan tambahkan Header Content-Type, browser akan mengaturnya otomatis sebagai multipart/form-data
    });

    const res = await response.json().catch(() => null);
    if (res && res.status === "success") {
      showToast("Berhasil!", res.message);
      loadDataPemda(); // Refresh data setelah simpan
    } else {
      const detail = res?.detail || res?.message || "Gagal menyimpan data";
      showToast("Gagal!", String(detail));
    }
  } catch (err) {
    appLog("error", "saveDataPemda gagal: " + ((err && err.stack) || err));
    showToast("Gagal!", "Terjadi kesalahan koneksi ke server: " + err.message);
  }
}

// Bangun URL absolut untuk aset backend (logo/upload) dari path relatif.
// Wajib memakai origin child_process dinamis — servis localhost statis (8000)
// sudah ditiadakan, dan pada build produksi halaman dimuat via file:// sehingga
// path relatif tidak akan pernah resolve tanpa origin eksplisit.
function assetUrl(path) {
  if (!path) return "";
  if (/^(https?:|data:|blob:|file:)/i.test(path)) return path;
  const root = getServerRoot();
  if (!root) {
    appLog(
      "error",
      `Aset tidak dapat dimuat — backend child_process belum siap: ${path}`,
    );
    return "";
  }
  return `${root}${path.startsWith("/") ? "" : "/"}${path}`;
}

// Fungsi Load Data (Panggil saat aplikasi dibuka atau tab diklik)
// BUG v1.2.4 lanjutan (toast "Error loading data: TypeError: Cannot set
// properties of null (setting 'value')"): GET /api/get-pemda menjawab 200,
// tetapi baris berikutnya `document.getElementById("kop-1").value = ...`
// crash karena elemen UI lama Kop/Pemda (kop-1, kop-2, kop-alamat,
// preview-logo-pemda, preview-logo-sekolah) sudah dihapus dari DOM dan
// digabung ke form Identitas Periode (idn-*).
//
// Perbaikan sesuai analisa: BUKAN sekadar `if (element)` senyap — data
// legacy /get-pemda kini disimpan ke state `_dataPemdaLegacy` agar tetap
// berguna sebagai FALLBACK (mis. saat form idn baru kosong), sementara
// pengisian elemen dilakukan lewat helper null-safe sehingga tidak ada
// lagi TypeError apa pun. Error juga dicatat ke app.log (sebelumnya blok
// catch hanya menampilkan toast sehingga kegagalan pasca-HTTP-200 tidak
// pernah terlihat di console/log).
let _dataPemdaLegacy = null;

async function loadDataPemda() {
  // Helper null-safe: isi .value hanya bila elemennya benar-benar ada.
  const setValSafe = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v ?? "";
    return !!el;
  };
  try {
    const response = await apiFetch(`${API_BASE}/get-pemda`);
    const res = await response.json();

    if (res.data) {
      // Simpan salinan legacy untuk fallback/preview fitur lain.
      _dataPemdaLegacy = res.data;

      // Elemen form lama (opsional — hilang di UI Identitas Periode baru).
      const adaFormLama =
        setValSafe("kop-1", res.data.nama_pemda || "") |
        setValSafe("kop-2", res.data.nama_sekolah || "") |
        setValSafe("kop-alamat", res.data.alamat_sekolah || "");

      if (res.data.logo_pemda) {
        const img = document.getElementById("preview-logo-pemda");
        if (img) {
          // Logo kini dikirim backend sebagai data URI base64 — pakai langsung,
          // tanpa assetUrl/cache-buster (data URI tidak perlu di-cache-bust).
          img.src = res.data.logo_pemda.startsWith("data:")
            ? res.data.logo_pemda
            : `${assetUrl(res.data.logo_pemda)}?t=${new Date().getTime()}`;
          img.style.display = "block";
          if (typeof syncLogoPlaceholder === "function")
            syncLogoPlaceholder(img);
        }
      }

      if (res.data.logo_sekolah) {
        const img = document.getElementById("preview-logo-sekolah");
        if (img) {
          img.src = res.data.logo_sekolah.startsWith("data:")
            ? res.data.logo_sekolah
            : `${assetUrl(res.data.logo_sekolah)}?t=${new Date().getTime()}`;
          img.style.display = "block";
          if (typeof syncLogoPlaceholder === "function")
            syncLogoPlaceholder(img);
        }
      }

      // tempat_surat
      if (typeof res.data.tempat_surat !== "undefined") {
        const el = document.getElementById("tempat_surat");
        if (el) el.value = res.data.tempat_surat || "";
        const preview = document.getElementById("preview-tempat-surat");
        if (preview) preview.innerText = res.data.tempat_surat || "";
      }

      if (!adaFormLama) {
        appLog(
          "info",
          "loadDataPemda: form Kop/Pemda lama tidak ada di DOM — data legacy disimpan di state (_dataPemdaLegacy) sebagai fallback; UI memakai form Identitas Periode.",
        );
      }
    }
  } catch (err) {
    // Catat ke app.log agar kegagalan pasca-HTTP-200 terlihat (bukan hanya toast).
    appLog("error", "loadDataPemda gagal: " + ((err && err.stack) || err));
    showToast("Gagal!", "Error loading data: " + err);
  }
}

// Live preview for Pemda tab (keberadaan: update preview nama & logo kecil)
function updatePemdaPreview() {
  const kop1 = document.getElementById("kop-1")?.value || "Nama Pemda";
  const kop2 =
    document.getElementById("kop-2")?.value || "Nama Satuan Pendidikan";
  const alamat =
    document.getElementById("kop-alamat")?.value ||
    "Alamat akan tampil di sini";

  const el1 = document.getElementById("preview-kop-1");
  if (el1) el1.innerText = kop1;
  const el2 = document.getElementById("preview-kop-2");
  if (el2) el2.innerText = kop2;
  const el3 = document.getElementById("preview-kop-alamat");
  if (el3) el3.innerText = alamat;

  const tempat = document.getElementById("tempat_surat")?.value || "";
  const el4 = document.getElementById("preview-tempat-surat");
  if (el4) el4.innerText = tempat;

  const large1 = document.getElementById("preview-logo-pemda");
  const small1 = document.getElementById("preview-logo-pemda-small");
  if (
    large1 &&
    small1 &&
    large1.src &&
    large1.src !== "#" &&
    large1.style.display !== "none"
  ) {
    small1.src = large1.src;
    small1.style.display = "block";
  } else if (small1) small1.style.display = "none";

  const large2 = document.getElementById("preview-logo-sekolah");
  const small2 = document.getElementById("preview-logo-sekolah-small");
  if (
    large2 &&
    small2 &&
    large2.src &&
    large2.src !== "#" &&
    large2.style.display !== "none"
  ) {
    small2.src = large2.src;
    small2.style.display = "block";
  } else if (small2) small2.style.display = "none";
}

// ==========================================================================
// IDENTITAS SATUAN PENDIDIKAN PER PERIODE (menu terpadu: kop + surat + pejabat)
// Backend: /identitas-periode (list, detail, simpan POST, hapus DELETE).
// Satu entri memuat kop/letterhead, logo, dan pejabat penanda tangan yang
// berlaku antara tanggal_awal..tanggal_akhir. Dokumen (Kwitansi/BAST/RAB)
// otomatis memakai entri yang periodanya mencakup tanggal dokumen.
// ==========================================================================

// Ambil nilai file <input type=file> sebagai data URI base64 (null bila kosong)
function readFileAsDataUri(input) {
  return new Promise((resolve, reject) => {
    const f = input && input.files && input.files[0];
    if (!f) return resolve(null);
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Gagal membaca file ${f.name}`));
    reader.readAsDataURL(f);
  });
}

// Tampilkan/sembunyikan <img> preview beserta placeholder kotaknya
function setIdnImgPreview(imgId, src) {
  const img = document.getElementById(imgId);
  if (!img) return;
  if (src) {
    img.src = src;
    img.style.display = "block";
  } else {
    img.src = "#";
    img.style.display = "none";
  }
  if (typeof syncLogoPlaceholder === "function") syncLogoPlaceholder(img);
}

// Muat daftar periode identitas + tandai entri aktif untuk tanggal uji.
// `maxRetry` menangani kasus backend menjawab 5xx sesaat setelah proses
// child_process melapor (mis. skema DB lama masih diselaraskan saat request
// pertama datang — bug "FETCH <- 500 GET /api/identitas-periode"). Backend
// sudah dipaksa menahan /health sampai skema siap, tetapi retry ringan ini
// tetap dipasang sebagai penjaga terakhir di sisi renderer.
//
// BUG v1.2.4 lanjutan: error 5xx harus di-retry TANPA terjebak di blok catch
// yang langsung berhenti. Dahulu `throw err` di dalam blok try tertangkap oleh
// `catch` fungsi itu sendiri sehingga percobaan ulang tidak pernah terjadi dan
// pengguna melihat "loadIdentitasPeriode gagal" sejak HTTP 500 pertama.
// Sekarang kegagalan 5xx dicatat lewat variabel `lastError` dan loop benar-
// benar mengulang; pesan error final baru ditampilkan setelah semua retry habis.
async function loadIdentitasPeriode(maxRetry = 3) {
  const listContainer = document.getElementById("idn-list");
  renderAsyncPanel(
    listContainer,
    "loading",
    "Memuat daftar periode identitas",
    "Memeriksa periode yang berlaku untuk tanggal pilihan.",
  );
  let attempt = 0;
  let lastError = null;
  for (;;) {
    attempt++;
    lastError = null;
    try {
      // ROOT CAUSE "FETCH <- 500 GET /api/identitas-periode" (baris URL di
      // bawah membentuk string dari Proxy API_BASE): bila fungsi ini sempat
      // berjalan sebelum _backendOrigin terisi, `${API_BASE}/...` menjadi
      // path RELATIF "/api/identitas-periode" yang tertangkap origin Vite
      // (5173) dan menjawab 500. Karena itu tunggu backend siap SEBELUM URL
      // dibentuk — apiFetch kini juga menunggu, tetapi pembentukan URL di
      // sini harus memakai origin yang sudah pasti ada.
      await ensureBackendReady();
      const tglEl = document.getElementById("idn-tgl-uji");
      const tgl = tglEl ? tglEl.value || "" : "";
      // API_BASE selalu prefix http://127.0.0.1:<port-dinamis>/api — JANGAN
      // pakai path relatif "/api/..." karena akan mengenai origin dev server
      // Vite (http://localhost:5173) yang tidak memiliki endpoint tersebut
      // (proxy Vite menunjuk ke port statis 8000 yang sudah dimatikan),
      // sehingga respons 500 kosong memicu "Unexpected end of JSON input".
      const url = `${API_BASE}/identitas-periode${tgl ? `?tanggal=${encodeURIComponent(tgl)}` : ""}`;
      const response = await apiFetch(url);
      const text = await response.text();
      let res = null;
      try {
        res = text ? JSON.parse(text) : null;
      } catch (_) {
        res = null;
      }
      if (!response.ok || !res) {
        const detail =
          (res && (res.detail || res.message)) || `HTTP ${response.status}`;
        lastError = new Error(
          `Backend menolak permintaan daftar identitas (${detail})`,
        );
        // 5xx dari backend yang sedang bersiap → tunggu sebentar lalu coba lagi.
        if (response.status >= 500 && attempt <= maxRetry) {
          const delay = 500 * attempt; // 500ms, 1s, 1.5s
          appLog(
            "warn",
            `loadIdentitasPeriode: HTTP ${response.status}, mencoba ulang (${attempt}/${maxRetry}) dalam ${delay} ms`,
          );
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
      } else {
        identitasPeriodeList = Array.isArray(res.data) ? res.data : [];
        identitasAktifId = res.aktif_id ?? null;
        renderIdentitasPeriodeList();
        updateIdentitasAktifInfo();
        return;
      }
    } catch (err) {
      // Kegagalan jaringan total (backend mati/di-blok) juga layak di-retry
      // beberapa kali selama masa startup, bukan langsung menyerah.
      lastError = err;
      if (attempt <= maxRetry) {
        const delay = 500 * attempt;
        appLog(
          "warn",
          `loadIdentitasPeriode: ${err && err.message ? err.message : err}, mencoba ulang (${attempt}/${maxRetry}) dalam ${delay} ms`,
        );
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
    }
    // Semua percobaan habis (atau respons non-5xx yang tetap ditolak) → lapor.
    const err =
      lastError || new Error("loadIdentitasPeriode: kegagalan tak terdefinisi");
    appLog("error", "loadIdentitasPeriode gagal: " + err);
    renderAsyncPanel(
      listContainer,
      "error",
      "Daftar periode identitas gagal dimuat",
      err.message,
    );
    showToast("Gagal!", "Tidak dapat memuat daftar identitas: " + err.message);
    return;
  }
}

function idnEscapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function idnFormatTgl(iso) {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  if (isNaN(d)) return iso;
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// Render tabel daftar periode identitas
function renderIdentitasPeriodeList() {
  const wrap = document.getElementById("idn-list");
  const cnt = document.getElementById("idn-count");
  if (cnt) cnt.textContent = identitasPeriodeList.length;
  if (!wrap) return;

  if (!identitasPeriodeList.length) {
    wrap.innerHTML = `<p style="color:#64748b;font-size:13px;margin:8px 0;">Belum ada entri identitas. Klik <strong>Tambah Identitas</strong> untuk membuat identitas pertama (kop, logo, dan pejabat untuk satu periode).</p>`;
    return;
  }

  const rows = identitasPeriodeList
    .map((it) => {
      const isAktif = identitasAktifId != null && it.id === identitasAktifId;
      const badge = isAktif
        ? `<span class="idn-status idn-status--print">Tercetak utk tanggal uji</span>`
        : "";
      const statusBadge = it.is_active
        ? `<span class="idn-status idn-status--active">Aktif</span>`
        : `<span class="idn-status idn-status--archive">Arsip</span>`;
      const periode = `${idnFormatTgl(it.tanggal_awal) || "-"} &ndash; ${it.tanggal_akhir ? idnFormatTgl(it.tanggal_akhir) : "sekarang"}`;
      return `
        <tr${isAktif ? ' class="idn-row--active"' : ""}>
          <td class="idn-school-cell">
            <strong>${idnEscapeHtml(it.nama_sekolah) || "<em>(nama kosong)</em>"}</strong>
            <small>${idnEscapeHtml(it.label) || idnEscapeHtml(it.nama_pemda)}</small>
          </td>
          <td class="idn-period-cell">${periode}</td>
          <td class="idn-head-cell">${idnEscapeHtml(it.nama_kepala_sekolah) || "-"}<small>NIP: ${idnEscapeHtml(it.nip_kepala_sekolah) || "-"}</small></td>
          <td class="idn-logo-cell">${it.logo_pemda ? iconSvg("check", 15) : "<span>&mdash;</span>"}<span class="idn-logo-divider">/</span>${it.logo_sekolah ? iconSvg("check", 15) : "<span>&mdash;</span>"}</td>
          <td class="idn-status-cell">${statusBadge}${badge}</td>
          <td class="idn-actions-cell">
            <button class="btn btn-secondary btn-sm" title="Edit entri ini" onclick="editIdentitasPeriode(${it.id})">${iconSvg("edit", 14)}<span>Edit</span></button>
            <button class="btn btn-secondary btn-sm" title="Duplikat sebagai periode baru" onclick="duplicateIdentitasPeriode(${it.id})">${iconSvg("plus", 14)}<span>Duplikat</span></button>
            <button class="btn btn-danger btn-sm" title="Hapus entri ini" onclick="deleteIdentitasPeriode(${it.id})">${iconSvg("trash", 14)}<span>Hapus</span></button>
          </td>
        </tr>`;
    })
    .join("");

  wrap.innerHTML = `
    <table class="data-table">
      <thead><tr>
        <th>Satuan Pendidikan / Label</th><th>Periode Berlaku</th><th>Kepala Satuan Pendidikan</th>
        <th style="text-align:center;">Logo Pemda / Sekolah</th><th>Status</th><th>Aksi</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

// Info singkat: entri mana yang akan tercetak untuk tanggal uji
function updateIdentitasAktifInfo() {
  const el = document.getElementById("idn-aktif-info");
  if (!el) return;
  const tglEl = document.getElementById("idn-tgl-uji");
  const tgl = tglEl ? tglEl.value : "";
  if (identitasAktifId != null) {
    const it = identitasPeriodeList.find((x) => x.id === identitasAktifId);
    el.innerHTML = `Dokumen bertanggal <strong>${idnFormatTgl(tgl)}</strong> akan memakai: <strong>${idnEscapeHtml(it?.nama_sekolah || "-")}</strong> (pejabat: ${idnEscapeHtml(it?.nama_kepala_sekolah || "-")})`;
  } else {
    el.innerHTML = `<span style="color:#b45309;">Tidak ada periode yang mencakup tanggal uji — sistem memakai fallback (entri aktif terbaru / pengaturan lama).</span>`;
  }
}

// Kosongkan form untuk membuat entri baru.
// FALLBACK DATA LAMA: saat menambah entri baru, field kop yang masih kosong
// diisi dari data legacy /get-pemda (_dataPemdaLegacy) — hasil pemetaan inilah
// yang dipakai backend bila belum ada satupun entri IdentitasPeriode, sehingga
// data warisan tidak hilang dan pengguna tinggal menyesuaikan periode barunya.
function resetIdentitasForm({ show = true } = {}) {
  identitasFormMode = "new";
  identitasEditingId = null;
  const formCard = document.getElementById("idn-form-card");
  if (formCard) formCard.hidden = !show;
  const form = document.getElementById("form-identitas");
  if (form) form.reset();
  [
    "idn-label",
    "idn-tanggal-awal",
    "idn-tanggal-akhir",
    "idn-pemda",
    "idn-sekolah",
    "idn-alamat",
    "idn-tempat",
    "idn-kepala",
    "idn-nip-kepala",
    "idn-bendahara",
    "idn-nip-bendahara",
    "idn-pengurus",
    "idn-nip-pengurus",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  const sel = document.getElementById("idn-active");
  if (sel) sel.value = "1";
  setIdnImgPreview("idn-preview-logo-pemda", "");
  setIdnImgPreview("idn-preview-logo-sekolah", "");

  // Isi awal dari data Pengaturan lama (fallback) bila sudah dimuat.
  const legacy = _dataPemdaLegacy || {};
  const prefill = (id, v) => {
    const el = document.getElementById(id);
    if (el && !el.value && v) el.value = v;
  };
  prefill("idn-pemda", legacy.nama_pemda);
  prefill("idn-sekolah", legacy.nama_sekolah);
  prefill("idn-alamat", legacy.alamat_sekolah);
  prefill("idn-tempat", legacy.tempat_surat);
  // Logo legacy datang sebagai data URI dari /get-pemda → tampilkan di preview.
  setIdnImgPreview("idn-preview-logo-pemda", legacy.logo_pemda || "");
  setIdnImgPreview("idn-preview-logo-sekolah", legacy.logo_sekolah || "");
  _idnLogoPemdaKeep = "";
  _idnLogoSekolahKeep = "";

  const title = document.getElementById("idn-form-title");
  if (title) title.innerHTML = `${iconSvg("edit", 17)} Periode Identitas`;
  updateIdentitasPreview();
}

// Isi form dari satu entri (dipakai Edit & Duplikat)
function isiFormDariIdentitas(d, { duplikat = false } = {}) {
  const formCard = document.getElementById("idn-form-card");
  if (formCard) formCard.hidden = false;
  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v ?? "";
  };
  setVal("idn-label", d.label);
  setVal("idn-tanggal-awal", d.tanggal_awal);
  setVal("idn-tanggal-akhir", d.tanggal_akhir);
  setVal("idn-pemda", d.nama_pemda);
  setVal("idn-sekolah", d.nama_sekolah);
  setVal("idn-alamat", d.alamat_sekolah);
  setVal("idn-tempat", d.tempat_surat);
  setVal("idn-kepala", d.nama_kepala_sekolah);
  setVal("idn-nip-kepala", d.nip_kepala_sekolah);
  setVal("idn-bendahara", d.nama_bendahara);
  setVal("idn-nip-bendahara", d.nip_bendahara);
  setVal("idn-pengurus", d.nama_pengurus_barang);
  setVal("idn-nip-pengurus", d.nip_pengurus_barang);
  const sel = document.getElementById("idn-active");
  if (sel) sel.value = d.is_active ? "1" : "0";

  // Logo: kirim apa adanya ke backend agar tetap dipertahankan saat update
  // (nilai non-empty yang bukan data URI dianggap "pertahankan").
  setIdnImgPreview("idn-preview-logo-pemda", d.logo_pemda || "");
  setIdnImgPreview("idn-preview-logo-sekolah", d.logo_sekolah || "");
  _idnLogoPemdaKeep = d.logo_pemda || "";
  _idnLogoSekolahKeep = d.logo_sekolah || "";

  if (duplikat) {
    identitasFormMode = "new";
    identitasEditingId = null;
    const title = document.getElementById("idn-form-title");
    if (title)
      title.innerHTML = `${iconSvg("plus", 17)} Tambah Identitas (hasil duplikat — sesuaikan tanggal & datanya)`;
  } else {
    identitasFormMode = "edit";
    identitasEditingId = d.id;
    const title = document.getElementById("idn-form-title");
    if (title)
      title.innerHTML = `${iconSvg("edit", 17)} Edit Identitas #${d.id} — ${d.nama_sekolah || "(tanpa nama)"}`;
  }
  updateIdentitasPreview();
}

// Penanda "logo lama dipertahankan" selama mode edit (diisi oleh isiFormDariIdentitas)
var _idnLogoPemdaKeep = "";
var _idnLogoSekolahKeep = "";

async function editIdentitasPeriode(id) {
  try {
    const response = await apiFetch(`${API_BASE}/identitas-periode/${id}`);
    const res = await response.json();
    if (!res || res.status !== "success" || !res.data) {
      showToast("Gagal!", res?.detail || "Entri tidak ditemukan");
      return;
    }
    isiFormDariIdentitas(res.data);
    document
      .getElementById("idn-form-card")
      ?.scrollIntoView({ behavior: "smooth" });
  } catch (err) {
    showToast("Gagal!", "Error memuat detail: " + err.message);
  }
}

async function duplicateIdentitasPeriode(id) {
  try {
    const response = await apiFetch(`${API_BASE}/identitas-periode/${id}`);
    const res = await response.json();
    if (!res || res.status !== "success" || !res.data) {
      showToast("Gagal!", res?.detail || "Entri tidak ditemukan");
      return;
    }
    isiFormDariIdentitas(res.data, { duplikat: true });
    document
      .getElementById("idn-form-card")
      ?.scrollIntoView({ behavior: "smooth" });
  } catch (err) {
    showToast("Gagal!", "Error menduplikat: " + err.message);
  }
}

async function deleteIdentitasPeriode(id) {
  const it = identitasPeriodeList.find((x) => x.id === id);
  const ok = await UI.confirm(
    `Hapus identitas "${it?.nama_sekolah || "#" + id}" (periode ${idnFormatTgl(it?.tanggal_awal) || "-"} s.d. ${it?.tanggal_akhir ? idnFormatTgl(it.tanggal_akhir) : "sekarang"})?\n\nDokumen pada rentang tanggal tersebut akan jatuh ke entri lain/fallback.`,
    { title: "Hapus Identitas Periode", okText: "Hapus", danger: true },
  );
  if (!ok) return;
  try {
    const response = await apiFetch(`${API_BASE}/identitas-periode/${id}`, {
      method: "DELETE",
    });
    const res = await response.json().catch(() => null);
    if (res && res.status === "success") {
      showToast("Berhasil!", res.message || "Entri identitas dihapus.");
      if (identitasEditingId === id) resetIdentitasForm({ show: false });
      loadIdentitasPeriode();
      loadDataPemda().then(() => {
        if (typeof updatePemdaPreview === "function") updatePemdaPreview();
      });
    } else {
      showToast("Gagal!", String(res?.detail || "Gagal menghapus entri"));
    }
  } catch (err) {
    showToast("Gagal!", "Error koneksi: " + err.message);
  }
}

// Simpan entri (POST JSON). File logo dibaca menjadi data URI base64.
async function saveIdentitasPeriode() {
  const val = (id) => document.getElementById(id)?.value?.trim() || "";
  const tanggalAwal = val("idn-tanggal-awal");
  if (!tanggalAwal) {
    showToast("Perhatian!", "Tanggal awal berlaku wajib diisi.");
    return;
  }
  const tanggalAkhir = val("idn-tanggal-akhir");
  if (tanggalAkhir && tanggalAkhir < tanggalAwal) {
    showToast(
      "Perhatian!",
      "Tanggal akhir tidak boleh lebih kecil dari tanggal awal.",
    );
    return;
  }

  let logoPemda, logoSekolah;
  try {
    logoPemda = await readFileAsDataUri(
      document.getElementById("idn-logo-pemda"),
    );
    logoSekolah = await readFileAsDataUri(
      document.getElementById("idn-logo-sekolah"),
    );
  } catch (err) {
    showToast("Gagal!", err.message);
    return;
  }
  // Tidak ada file baru → pertahankan logo lama (kirim penanda non-empty)
  if (!logoPemda)
    logoPemda = identitasFormMode === "edit" ? _idnLogoPemdaKeep || "" : "";
  if (!logoSekolah)
    logoSekolah = identitasFormMode === "edit" ? _idnLogoSekolahKeep || "" : "";

  const payload = {
    id: identitasFormMode === "edit" ? identitasEditingId : null,
    label: val("idn-label"),
    tanggal_awal: tanggalAwal,
    tanggal_akhir: tanggalAkhir,
    is_active: (document.getElementById("idn-active")?.value || "1") === "1",
    nama_pemda: val("idn-pemda"),
    nama_sekolah: val("idn-sekolah"),
    alamat_sekolah: val("idn-alamat"),
    tempat_surat: val("idn-tempat"),
    logo_pemda: logoPemda,
    logo_sekolah: logoSekolah,
    nama_kepala_sekolah: val("idn-kepala"),
    nip_kepala_sekolah: val("idn-nip-kepala"),
    nama_bendahara: val("idn-bendahara"),
    nip_bendahara: val("idn-nip-bendahara"),
    nama_pengurus_barang: val("idn-pengurus"),
    nip_pengurus_barang: val("idn-nip-pengurus"),
  };

  try {
    const response = await apiFetch(`${API_BASE}/identitas-periode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const res = await response.json().catch(() => null);
    if (res && res.status === "success") {
      showToast("Berhasil!", res.message);
      resetIdentitasForm({ show: false });
      await loadIdentitasPeriode();
      // Sinkronkan pratinjau menu lama (kop/pemda legacy ikut terbarukan)
      loadDataPemda().then(() => {
        if (typeof updatePemdaPreview === "function") updatePemdaPreview();
      });
    } else {
      showToast("Gagal!", String(res?.detail || "Gagal menyimpan identitas"));
    }
  } catch (err) {
    showToast("Gagal!", "Terjadi kesalahan koneksi ke server: " + err.message);
  }
}

// Pratinjau kop surat langsung (live) dari isi form
function updateIdentitasPreview() {
  const val = (id) => document.getElementById(id)?.value?.trim() || "";
  const setText = (id, t, fb) => {
    const el = document.getElementById(id);
    if (el) el.textContent = t || fb;
  };
  setText("idn-kop-1", val("idn-pemda"), "NAMA PEMERINTAH DAERAH");
  setText("idn-kop-2", val("idn-sekolah"), "NAMA SATUAN PENDIDIKAN");
  setText("idn-kop-alamat", val("idn-alamat"), "Alamat akan tampil di sini");
  setText("idn-kop-tempat", val("idn-tempat"), "-");
  setText("idn-kop-kepala", val("idn-kepala"), "-");

  const awl = val("idn-tanggal-awal");
  const akh = val("idn-tanggal-akhir");
  setText(
    "idn-kop-periode",
    awl ? `${idnFormatTgl(awl)} – ${akh ? idnFormatTgl(akh) : "sekarang"}` : "",
    "Periode: -",
  );

  // Logo: file baru > src preview; tanpa file > src preview saat ini (dari edit)
  const lp = document.getElementById("idn-preview-logo-pemda");
  const ls = document.getElementById("idn-preview-logo-sekolah");
  const validSrc = (img) =>
    img && img.src && img.src !== "#" && img.style.display !== "none"
      ? img.src
      : "";
  setIdnImgPreview("idn-kop-logo-pemda", validSrc(lp));
  setIdnImgPreview("idn-kop-logo-sekolah", validSrc(ls));
}

// --- LOGIKA NOTIFIKASI TOAST --

// --- LOGIKA UPDATE ---
let releaseUpdateCheckButton = null;

function initUpdateListeners() {
  const statusContainer = document.getElementById("update-status-container");
  const checkStatus = document.getElementById("update-check-status");
  const progressBar = document.getElementById("download-bar");
  const progressBox = document.getElementById("download-progress-box");
  const restartBtn = document.getElementById("btn-restart");
  const navUpdateBtn = document.getElementById("nav-update-btn");
  const changelogContainer = document.getElementById("changelog-container");
  let latestChangelogPromise = null;

  if (!window.electronAPI) return;

  async function fetchLatestChangelog() {
    if (!latestChangelogPromise) {
      latestChangelogPromise = fetch(
        "https://api.github.com/repos/rofiq2774/Aplikasi-SPJ-BOSP-v2/releases/latest",
        {
          headers: { Accept: "application/vnd.github+json" },
        },
      )
        .then(async (response) => {
          if (!response.ok) throw new Error(`GitHub API ${response.status}`);
          const release = await response.json();
          const version = release.tag_name || release.name || "";
          const body = String(release.body || "").trim();
          if (!body) return version;
          return version ? `${version}\n${body}` : body;
        })
        .catch(() => null);
    }
    return latestChangelogPromise;
  }

  // --- Fungsi render changelog dinamis (DIPERBAIKI) ---
  function renderChangelog(notes) {
    // 1. Ambil elemen dengan aman
    const changelogContainer = document.getElementById("changelog-container");
    if (!changelogContainer) return;

    changelogContainer.innerHTML = ""; // Bersihkan isi lama

    if (!notes) {
      changelogContainer.innerHTML = renderAsyncStateMarkup({
        state: "loading",
        title: "Memuat catatan rilis terbaru",
        detail: "Mengambil informasi rilis.",
      });
      fetchLatestChangelog().then((latestNotes) => {
        renderChangelog(latestNotes || "Catatan rilis terbaru tidak tersedia.");
      });
      return;
    }

    const card = document.createElement("div");
    card.className = "card";
    card.style.maxWidth = "600px";
    card.style.margin = "20px auto";

    const title = document.createElement("h4");
    title.innerText = "Catatan Rilis:";
    card.appendChild(title);

    const content = document.createElement("div");
    content.style.background = "#f8fafc";
    content.style.padding = "15px";
    content.style.borderRadius = "8px";
    content.style.border = "1px solid #e2e8f0";
    content.style.fontSize = "13px";
    content.style.textAlign = "left";
    content.style.whiteSpace = "pre-wrap";

    // LOGIKA BARU: Cek apakah inputnya String (Format GitHub) atau Array
    if (typeof notes === "string") {
      content.textContent = notes;
    } else if (Array.isArray(notes)) {
      // Jika format Array (manual)
      notes.forEach((note) => {
        const p = document.createElement("p");
        p.innerText = note;
        content.appendChild(p);
      });
    } else {
      // Fallback jika format tidak dikenali
      content.innerText = JSON.stringify(notes);
    }

    card.appendChild(content);
    changelogContainer.appendChild(card);
  }

  // 1. UPDATE TERSEDIA (Auto Check)
  window.electronAPI.onUpdateAvailable((info) => {
    releaseUpdateCheckButton?.();
    releaseUpdateCheckButton = setButtonBusy(
      document.getElementById("btn-check-update"),
      "Mengunduh pembaruan",
    );
    if (navUpdateBtn) {
      navUpdateBtn.classList.add("has-update");
      const dotAv = navUpdateBtn.querySelector(".update-dot");
      if (dotAv) dotAv.hidden = false;
    }

    showToast(
      "Pembaruan Tersedia!",
      `Versi ${info.version} tersedia.`,
      "Lihat Progress",
      () => switchTab("update"),
    );

    statusContainer.style.display = "block";
    renderAsyncPanel(
      checkStatus,
      "loading",
      "Pembaruan tersedia",
      `Mengunduh versi ${info.version}.`,
    );
    progressBox.style.display = "block";
    progressBar.style.width = "0%";
    progressBar.innerText = "0%";
    progressBar.style.backgroundColor = "";

    // Render changelog dari info.releaseNotes (asumsi berupa array string)
    if (info.releaseNotes) {
      renderChangelog(info.releaseNotes); // Kirim apa adanya (String/Array)
    } else {
      renderChangelog(); // Pakai default jika kosong
    }
  });

  // 2. PROGRESS DOWNLOAD
  window.electronAPI.onDownloadProgress((progressObj) => {
    const percent = Math.round(progressObj.percent);
    progressBar.style.width = percent + "%";
    progressBar.innerText = percent + "%";
    progressBar.setAttribute("aria-valuenow", String(percent));

    if (document.getElementById("tab-update").classList.contains("active")) {
      statusContainer.style.display = "block";
      progressBox.style.display = "block";
    }
  });

  // 3. UPDATE SELESAI DIDOWNLOAD
  window.electronAPI.onUpdateDownloaded(() => {
    releaseUpdateCheckButton?.();
    releaseUpdateCheckButton = null;
    navUpdateBtn.classList.remove("has-update");
    const dotDl = navUpdateBtn.querySelector(".update-dot");
    if (dotDl) dotDl.hidden = true;

    showToast(
      "Siap Instalasi",
      "Pembaruan selesai diunduh. Restart aplikasi?",
      "Restart Aplikasi Sekarang",
      () => restartAndInstall(),
    );

    renderAsyncPanel(
      checkStatus,
      "success",
      "Pembaruan selesai diunduh",
      "Restart aplikasi untuk menerapkan pembaruan.",
    );
    progressBar.style.width = "100%";
    progressBar.innerText = "Selesai";
    progressBar.setAttribute("aria-valuenow", "100");
    progressBar.style.backgroundColor = "#28a745";
    restartBtn.style.display = "block";
  });

  // 4. ERROR
  window.electronAPI.onUpdateError((err) => {
    releaseUpdateCheckButton?.();
    releaseUpdateCheckButton = null;
    console.error(err);
    progressBox.style.display = "none";
    renderAsyncPanel(
      checkStatus,
      "error",
      "Pembaruan gagal",
      err?.message ||
        (typeof err === "string" ? err : "") ||
        "Terjadi kesalahan koneksi saat memeriksa pembaruan.",
    );
    renderChangelog();
  });

  // 5. TIDAK ADA UPDATE
  window.electronAPI.onUpdateNotAvailable(() => {
    releaseUpdateCheckButton?.();
    releaseUpdateCheckButton = null;
    renderAsyncPanel(
      checkStatus,
      "success",
      "Aplikasi sudah versi terbaru",
    );
    progressBox.style.display = "none";

    showToast("Tidak Ada Pembaruan", "Aplikasi Anda sudah versi terbaru.");

    // render changelog default
    renderChangelog();
  });

  // Tampilkan changelog rilis terbaru dari GitHub saat halaman pembaruan dibuka.
  renderChangelog();
}

// Fungsi manual check (jika user klik tombol)
async function checkForUpdates() {
  const statusContainer = document.getElementById("update-status-container");

  statusContainer.style.display = "block";
  renderAsyncPanel(
    document.getElementById("update-check-status"),
    "loading",
    "Memeriksa pembaruan",
    "Menghubungi layanan pembaruan.",
  );
  // pastikan preload jalan
  if (!window.electronAPI) {
    renderAsyncPanel(
      document.getElementById("update-check-status"),
      "error",
      "Pemeriksaan pembaruan tidak tersedia",
      "Electron API tidak tersedia.",
    );
    return;
  }

  try {
    const isDev = await window.electronAPI.isDev();

    if (isDev) {
      renderAsyncPanel(
        document.getElementById("update-check-status"),
        "warning",
        "Pembaruan tidak tersedia",
        "Cek pembaruan tidak tersedia di mode development.",
      );
      return;
    }

    // PRODUCTION → cek update
    releaseUpdateCheckButton?.();
    releaseUpdateCheckButton = setButtonBusy(
      document.getElementById("btn-check-update"),
      "Memeriksa pembaruan",
    );
    window.electronAPI.checkForUpdates();
  } catch (err) {
    releaseUpdateCheckButton?.();
    releaseUpdateCheckButton = null;
    renderAsyncPanel(
      document.getElementById("update-check-status"),
      "error",
      "Pemeriksaan pembaruan gagal",
      err?.message || String(err) || "Gagal memeriksa pembaruan.",
    );
    showToast("Error!", err);
  }
}

function restartAndInstall() {
  window.electronAPI.restartApp();
}

function filterData(dataArray, keyword, keys) {
  if (!keyword || keyword.trim() === "") return dataArray;
  const lowerKeyword = keyword.toLowerCase();
  return dataArray.filter((item) => {
    return keys.some((key) => {
      const val = item[key];
      return val && String(val).toLowerCase().includes(lowerKeyword);
    });
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  // Bangun kerangka UI (sidebar + seluruh tab/form/table) LEBIH DULU agar
  // isi halaman langsung tampil, baru backend child_process disiapkan dan
  // data dimuat. (Sebelumnya `await ensureBackendReady()` mendahului
  // initApp(): saat backend lambat siap, halaman tampak kosong.)
  initApp();
  await ensureBackendReady();
  try {
    await loadFiscalContexts();
  } catch (error) {
    showToast(
      "Error!",
      error.message || "Gagal memuat pilihan tahun anggaran.",
    );
  }
  loadPengaturan();
  loadMasterKegiatan();
  loadMasterRekeningBelanja();
  loadKwitansiList();
  loadDataBKU();

  // Tab awal adalah "identitas": siapkan tanggal uji + muat daftar periode.
  const tglUji = document.getElementById("idn-tgl-uji");
  if (tglUji && !tglUji.value) {
    tglUji.value = new Date().toISOString().slice(0, 10);
  }
  // Uratan baru (bug toast "Error loading data: Cannot set properties of
  // null"): resetIdentitasForm() kini memakai _dataPemdaLegacy sebagai
  // isian awal fallback, sehingga data kop/lama dari /get-pemda HARUS
  // sudah selesai dimuat sebelum form di-reset — kalau tidak, prefill
  // selalu kosong saat aplikasi pertama dibuka.
  await loadDataPemda();
  updatePemdaPreview();
  resetIdentitasForm({ show: false });
  loadIdentitasPeriode();

  // SETUP EVENT LISTENER PENCARIAN SETELAH initApp() SELESAI
  setupSearchListener();
});

// Fungsi untuk setup event listener pencarian dengan event delegation
function setupSearchListener() {
  document.removeEventListener("input", handleGlobalSearch);
  document.addEventListener("input", handleGlobalSearch);
}

// Handler untuk global search
function handleGlobalSearch(e) {
  // Hanya proses jika event target adalah globalSearchInput
  if (e.target.id !== "globalSearchInput") return;

  const keyword = e.target.value;

  // Cek kita sedang di tab mana?
  switch (activeTab) {
    case "master": // Referensi Kegiatan
      const filteredKegiatan = filterData(masterKegiatan, keyword, [
        "kode_kegiatan",
        "nama_kegiatan",
      ]);
      renderMasterKegiatan(filteredKegiatan);
      break;

    case "master-barang":
      renderMasterBarangArkas(0);
      break;

    case "draft-rkas":
      searchDraftRkas();
      break;

    case "rekening": // Rekening Belanja
      const filteredRekening = filterData(masterRekeningBelanja, keyword, [
        "kode_rekening_belanja",
        "nama_rekening_belanja",
        "rekap_rekening_belanja",
        "nilai_kapitalisasi_belanja",
      ]);
      renderMasterRekeningBelanja(filteredRekening);
      break;

    case "data-bku": // Data BKU
      if (bkuData && bkuData.transaksi) {
        const filteredBKU = filterData(bkuData.transaksi, keyword, [
          "tanggal",
          "kode_rekening",
          "nama_toko",
          "alamat_toko",
          "no_telp_toko",
          "npwp_toko",
          "no_nota",
          "satuan",
          "volume",
          "uraian",
          "no_bukti",
          "kode_kegiatan",
          "harga_satuan",
          "pengeluaran",
        ]);
        renderBKUResult(filteredBKU);
      }
      break;

    case "kwitansi": // Daftar SPJ
      if (bkuData && bkuData.kwitansi_list) {
        const filteredKwitansi = filterData(bkuData.kwitansi_list, keyword, [
          "no_bukti",
          "nomor_kwitansi",
          "nama_toko",
          "nama_kegiatan",
          "tanggal",
          "npwp_toko",
          "alamat_toko",
          "thp",
          "tahun",
          "tanggal_nota",
          "jumlah",
        ]);
        if (typeof renderKwitansiList === "function")
          renderKwitansiList(filteredKwitansi);
      }
      break;
  }
}

// Lipat/buka sidebar (dipanggil tombol di topbar); state diingat antar reload.
window.toggleSidebar = function () {
  const sb = document.getElementById("sidebar");
  if (!sb) return;
  const collapsed = sb.classList.toggle("collapsed");
  try {
    localStorage.setItem("spj-sidebar-collapsed", collapsed ? "1" : "0");
  } catch (e) {}
};

function restoreSidebarState() {
  try {
    if (localStorage.getItem("spj-sidebar-collapsed") === "1") {
      const sb = document.getElementById("sidebar");
      if (sb) sb.classList.add("collapsed");
    }
  } catch (e) {}
}

// Initialize app
function initApp() {
  const root = document.getElementById("app");
  let appVersion = "-";
  window.electronAPI.getAppVersion().then((v) => {
    ["current-version", "update-version-box"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.innerText = v;
    });
  });
  const NAV = [
    {
      tab: "identitas",
      label: "Identitas Satuan Pendidikan",
      icon: "school",
      color: "blue",
    },
    { section: "Transaksi" },
    {
      tab: "master",
      label: "Referensi Kegiatan",
      icon: "book",
      color: "indigo",
    },
    {
      tab: "master-barang",
      label: "Referensi Barang",
      icon: "package",
      color: "amber",
    },
    {
      tab: "rekening",
      label: "Rekening Belanja",
      icon: "landmark",
      color: "green",
    },
    { tab: "draft-rkas", label: "Draft RKAS", icon: "fileText", color: "blue" },
    { tab: "rkas", label: "RKAS", icon: "calendar", color: "teal" },
    {
      tab: "bku",
      label: "Upload BKU",
      icon: "upload",
      color: "slate",
      disabled: true,
    },
    { tab: "data-bku", label: "Data BKU", icon: "barChart", color: "green" },
    { tab: "kwitansi", label: "Daftar SPJ", icon: "receipt", color: "amber" },
    { tab: "pajak", label: "Rekap Pajak", icon: "landmark", color: "red" },
    { tab: "rekap", label: "Rekap Belanja", icon: "trendingUp", color: "teal" },
    { section: "Sistem" },
    { tab: "dukung", label: "Dukung Kami", icon: "heart", color: "rose" },
    {
      tab: "update",
      label: "Pembaruan Aplikasi",
      icon: "refreshCw",
      color: "slate",
      id: "nav-update-btn",
    },
  ];
  const navHtml = NAV.map((n) =>
    n.section
      ? `<div class="sidebar-section">${n.section}</div>`
      : `<button class="tab-btn${n.disabled ? " disabled" : ""}" data-tab="${n.tab}" data-nav-color="${n.color || "slate"}" aria-label="${n.label}" title="${n.disabled ? "Fitur sementara dinonaktifkan" : n.label}"${n.id ? ` id="${n.id}"` : ""}${n.disabled ? " disabled" : ""}${n.disabled ? "" : ` onclick="switchTab('${n.tab}')"`}><span class="tab-icon">${iconSvg(n.icon, 17)}</span><span class="tab-label">${n.label}</span><span class="update-dot" hidden></span></button>`,
  ).join("");

  // #app adalah satu-satunya elemen di <body>; dialah yang menjadi baris
  // flex (sidebar + area utama). body TIDAK boleh display:flex, karena
  // saat innerHTML masih kosong body punya tinggi 0 sehingga seluruh isi
  // "tertindih"/tidak terlihat.
  root.classList.add("app-layout");
  // Bersihkan sisa markup lama sebelum membangun ulang (hindari dua sidebar)
  while (root.firstChild) root.removeChild(root.firstChild);
  root.innerHTML = `
        <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
        <linearGradient id="brandGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#4f8df9"/><stop offset="1" stop-color="#2563eb"/>
        </linearGradient></defs></svg>
        <aside class="sidebar" id="sidebar">
            <div class="sidebar-brand">
                <span class="brand-badge">${iconSvg("clipboard", 20)}</span>
                <div class="brand-text">
                    <div class="brand-title">SPJ BOSP</div>
                    <div class="brand-sub">Aplikasi SPJ dari ARKAS</div>
                </div>
            </div>
            <nav class="sidebar-nav">${navHtml}</nav>
            <div class="sidebar-footer">
                <span class="version-pill">${iconSvg("package", 14)} v<span id="current-version">-</span></span>
            </div>
        </aside>
        <div class="main-area">
        <header class="topbar">
            <button class="btn btn-secondary btn-sm sidebar-toggle" onclick="toggleSidebar()" title="Sembunyikan/tampilkan menu">${iconSvg("panelLeft", 16)}</button>
            <h1 class="page-title" id="pageTitle">Identitas Satuan Pendidikan</h1>
            <div class="search-container">
                <span class="search-wrap"><span class="search-icon">${iconSvg("search", 15)}</span>
                  <input type="text" id="globalSearchInput" class="form-control" placeholder="Cari data di menu ini..."></span>
            </div>
        </header>
        <div class="app-shell selectable">
        <div id="message"></div>
<div id="tab-update" class="tab-content">
            <div class="card" style="max-width: 600px; margin: 0 auto; text-align: center;">
                <h3>${iconSvg("refreshCw", 17)} Pembaruan Aplikasi</h3>
                <div style="margin-bottom: 20px;">
                    <p style="color: #64748b;">Versi Aplikasi Saat Ini:</p>
                    <h2 style="margin-top: -10px; color: var(--primary);" id="update-version-box">-</h2>
                </div>
                
                <div id="update-actions">
                    <button class="btn btn-primary" id="btn-check-update" onclick="checkForUpdates()">
                        ${iconSvg("search", 15)} Cek Pembaruan
                    </button>
                </div>

                <div id="update-status-container" class="update-status-panel" style="margin-top: 25px; display:none;">
                    <div id="update-check-status"></div>
                    
                    <div id="download-progress-box" class="progress-container">
                        <div id="download-bar" class="progress-bar" role="progressbar" aria-label="Progres unduhan pembaruan" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">0%</div>
                    </div>
                    
                    <div id="update-details" class="update-status-text"></div>
                    
                    <button id="btn-restart" class="btn btn-success" style="display:none; margin-top:15px; width:100%;" onclick="restartAndInstall()">
                        ${iconSvg("rocket", 15)} Mulai Ulang &amp; Terapkan Update
                    </button>
                </div>
            </div>
            
            <div id="changelog-container"></div>
        </div><!-- /#tab-update -->

<div id="tab-dukung" class="tab-content">
    <section class="support-card">
        <div class="support-copy">
            <span class="support-icon">${iconSvg("heart", 22)}</span>
            <h2>Dukung Pengembangan Aplikasi</h2>
            <p>
                Jika aplikasi ini membantu pekerjaan Anda, dukungan melalui Saweria
                akan membantu biaya pengembangan dan pemeliharaan aplikasi.
            </p>
            <p class="support-thanks">Terima kasih atas dukungan Anda!</p>
        </div>
        <div class="saweria-widget-frame">
            <img
                src="../assets/saweria-qr.png"
                alt="QR Saweria untuk mendukung pengembangan aplikasi"
                width="300"
                height="300"
            >
        </div>
        <a
            class="btn btn-primary support-saweria-link"
            href="https://saweria.co/widgets/qr?streamKey=9fa01af30cb97401653a0d92eb5935f7"
            target="_blank"
            rel="noopener noreferrer"
        >Buka QR Saweria</a>
    </section>
</div><!-- /#tab-dukung -->

<div id="tab-data-bku" class="tab-content">
    <div class="card">
        <div class="view-heading-row" style="display: flex; justify-content: space-between; align-items: center; flex-wrap:wrap; gap:12px; margin-bottom: 15px;">
            <h3>${iconSvg("barChart", 17)} Data BKU</h3>
                <div class="bku-toolbar">
                    <select id="bku-scope-filter" class="form-control" onchange="loadDataBKU()">
                        <option value="all">Semua tahun / sumber dana / anggaran</option>
                    </select>
                    <select id="bku-thp-filter" class="form-control" onchange="renderBKUResult()" title="Tahap I: Januari–Juni; Tahap II: Juli–Desember">
                        <option value="all">Semua tahap</option>
                        <option value="1">Tahap 1</option>
                        <option value="2">Tahap 2</option>
                    </select>
                    <select id="bku-month-filter" class="form-control" onchange="renderBKUResult()">
                        <option value="all">Semua bulan</option>
                        <option value="1">Januari</option>
                        <option value="2">Februari</option>
                        <option value="3">Maret</option>
                        <option value="4">April</option>
                        <option value="5">Mei</option>
                        <option value="6">Juni</option>
                        <option value="7">Juli</option>
                        <option value="8">Agustus</option>
                        <option value="9">September</option>
                        <option value="10">Oktober</option>
                        <option value="11">November</option>
                        <option value="12">Desember</option>
                    </select>
                    <button id="btn-hapus-bku-terpilih" class="btn btn-danger" onclick="deleteSelectedTransaksi()" disabled>Hapus Terpilih</button>
                    <button class="btn btn-primary" onclick="loadDataBKU()">${iconSvg("refreshCw", 15)} Segarkan Data</button>
                    <button id="btn-sync-bku-arkas" class="btn btn-success" onclick="syncArkas()" title="Impor data BKU dari database ARKAS">Sinkron ARKAS</button>
                    <button class="btn btn-outline-primary" onclick="openManualBKUForm()" title="Fitur sementara dinonaktifkan" disabled>＋ Tambah Manual</button>
                </div>
        </div>
        <div id="bku-sync-status" class="async-operation-status"></div>
                <div class="table-scroll">
                    <table id="table-bku" style="width:100%; border-collapse:collapse;">
                        <thead>
                            <tr>
                                <th style="width:44px;text-align:center;"><input type="checkbox" id="bku-select-all" aria-label="Pilih semua transaksi yang tampil" onchange="setBkuVisibleSelection(this.checked)"></th>
                                <th>No. Bukti</th>
                                <th>Tanggal</th>
                                <th>Kode Kegiatan</th>
                                <th>Kode Rekening</th>
                                <th>Nama Barang/Jasa</th>
                                <th>Toko/Penerima</th>
                                <th>Volume</th>
                                <th>Satuan</th>
                                <th>Harga Satuan</th>
                                <th>Harga</th>
                                <th style="width:120px; text-align:center">Aksi</th>
                                <th>Keterangan</th>
                            </tr>
                        </thead>
                        <tbody id="bku-body">
                            </tbody>
                    </table>
                </div>
    </div>
</div>
<style>
    /* Menyembunyikan input file asli */
    #bkuFile {
        display: none;
    }

    /* Membuat area upload yang bisa diklik */
    .custom-upload-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 150px;
        border: 2px dashed #4a90e2;
        border-radius: 12px;
        background: #f8fbff;
        cursor: pointer;
        transition: all 0.3s;
        margin-bottom: 15px;
    }

    .custom-upload-btn:hover {
        background: #eef5ff;
        border-color: #28a745;
    }

    .plus-icon {
        font-size: 40px;
        color: #4a90e2;
        margin-bottom: 8px;
    }

    .file-list {
        text-align: left;
        font-size: 13px;
        margin-top: 10px;
        color: #555;
        max-height: 150px;
        overflow-y: auto;
    }

    .file-item {
        background: #eee;
        padding: 4px 10px;
        border-radius: 4px;
        margin-bottom: 4px;
        display: flex;
        justify-content: space-between;
    }

    /* Scrollable table with sticky header (reusable) */
    .table-scroll {
        max-height: 60vh;
        overflow-y: auto;
        border: 1px solid #e6e6e6;
        border-radius: 8px;
        background: white;
    }
    .table-scroll table {
        width: 100%;
        border-collapse: collapse;
    }
    .table-scroll thead th {
        position: sticky;
        top: 0;
        background: #fff;
        z-index: 3;
        border-bottom: 2px solid #ddd;
        padding: 10px;
        text-align: left;
    }
    .table-scroll tbody td {
        padding: 10px;
        border-bottom: 1px solid #f1f1f1;
    }
</style>

<div id="tab-bku" class="tab-content tab-bku-upload">
    <div class="card bku-upload-card">
        <div class="upload-zone" style="padding: 24px;">
            
            <div style="display:flex; gap:24px; align-items:stretch; justify-content:center; flex-wrap:wrap;">
                
                <div style="flex:1; min-width:300px; display: flex; flex-direction: column;">
                    <label style="display: block; font-weight: 600; margin-bottom: 8px; color: #444; font-size: 14px;">Dokumen Utama</label>
                    <div style="border: 1px solid #edf2f7; padding: 16px; border-radius: 12px; background:#fdfdfd; flex: 1; display: flex; flex-direction: column;">
                        <div class="custom-upload-btn" onclick="document.getElementById('bkuFile').click()" 
                             style="width: 100%; padding: 20px; border: 2px dashed #d1d5db; border-radius: 10px; background: #fafafa; cursor: pointer; text-align: center; transition: all 0.3s ease;">
                            <span style="font-weight: bold; color: #2563eb; display: block; font-size: 15px;">${iconSvg("paperclip", 15)} Pilih File BKU (PDF)</span>
                            <span style="font-size: 11px; color: #6b7280; margin-top: 4px; display:block;">Maksimal 12 file</span>
                        </div>
                        <input type="file" id="bkuFile" accept=".pdf" multiple onchange="updateFileList()" style="display:none;">
                        <div id="selected-files" class="file-list" style="margin-top: 10px; flex-grow: 1;"></div>
                        
                        <div style="display:flex; gap:10px; margin-top:15px;">
                            <button class="btn btn-success" style="flex:2; padding: 10px; border-radius: 8px; font-weight: 600; background-color: #10b981; border: none; color: white; font-size: 13px;" onclick="uploadBKU()">${iconSvg("search", 14)} Ekstrak Data</button>
                            <button class="btn btn-secondary" style="flex:1; padding: 10px; border-radius: 8px; background-color: #6b7280; border: none; color: white; font-size: 13px;" onclick="resetBkuSelection()">Reset</button>
                        </div>
                    </div>
                </div>
                <div style="flex:1; min-width:300px; display: flex; flex-direction: column;">
                    <label style="display: block; font-weight: 600; margin-bottom: 8px; color: #444; font-size: 14px;">Dokumen Pendukung</label>
                    <div style="border: 1px solid #edf2f7; padding: 16px; border-radius: 12px; background:#fdfdfd; flex: 1; display: flex; flex-direction: column; box-shadow: inset 0 2px 4px rgba(0,0,0,0.02);">                        
                        <div class="custom-upload-btn" onclick="document.getElementById('bhpFile').click()" 
                             style="width: 100%; padding: 20px; border: 2px dashed #d1d5db; border-radius: 10px; background: #fafafa; cursor: pointer; text-align: center; transition: all 0.3s ease;">
                            <span style="font-weight: bold; color: #2563eb; display: block; font-size: 15px;">${iconSvg("paperclip", 15)} Pilih File BHP/BHM</span>
                            <span style="font-size: 11px; color: #6b7280; margin-top: 4px; display:block;">File PDF pendukung</span>
                        </div>
                            <input type="hidden" id="bhp-type"  value="BHP">
                        <input type="file" id="bhpFile" accept=".pdf" multiple style="display:none" onchange="updateBhpFileList()">
                        <div id="selected-bhp-files" class="file-list" style="margin-top:10px; flex-grow: 1;"></div>
                        
                        <div style="display:flex; gap:10px; margin-top:15px;">
                            <button class="btn btn-success" style="flex:2; font-size: 13px; padding: 10px; border-radius: 8px; background-color: #10b981; border: none; color: white; font-weight: 600;" onclick="extractBHP()">${iconSvg("search", 14)} Ekstrak Data</button>
                            <button class="btn btn-secondary" style="flex:1; font-size: 13px; border-radius: 8px; background-color: #6b7280; border: none; color: white;" onclick="resetBhpSelection()">Reset</button>
                        </div>
                    </div>
                </div>
                
            </div>
        </div>
                        <div id="bku-action-buttons" style="display: none;">
                <button onclick="saveTransaksi()" class="btn btn-primary">Simpan Data</button>
                </div>
    </div>
</div>

        <div id="tab-kwitansi" class="tab-content">
            <div class="card">
                <div class="view-heading-row" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px;">
                    <h3 style="margin:0">${iconSvg("receipt", 17)} Daftar Draft SPJ</h3>
                    <div id="kwitansi-stats"></div>
                </div>
                <div class="scope-filter-toolbar">
                    <label for="spj-scope-filter" style="font-size:12px;">Filter tahun / sumber dana / anggaran:</label>
                    <select id="spj-scope-filter" class="form-control" onchange="loadKwitansiList()" style="max-width:420px;">
                        <option value="all">Semua tahun / sumber dana / anggaran</option>
                    </select>
                    <label for="spj-thp-filter" style="font-size:12px;">Tahap:</label>
                    <select id="spj-thp-filter" class="form-control" onchange="loadKwitansiList()" style="max-width:180px;">
                        <option value="all">Semua tahap</option>
                        <option value="1">Tahap 1</option>
                        <option value="2">Tahap 2</option>
                    </select>
                    <label for="spj-month-filter" style="font-size:12px;">Bulan:</label>
                    <select id="spj-month-filter" class="form-control" onchange="loadKwitansiList()" style="max-width:180px;">
                        <option value="all">Semua bulan</option>
                        <option value="1">Januari</option>
                        <option value="2">Februari</option>
                        <option value="3">Maret</option>
                        <option value="4">April</option>
                        <option value="5">Mei</option>
                        <option value="6">Juni</option>
                        <option value="7">Juli</option>
                        <option value="8">Agustus</option>
                        <option value="9">September</option>
                        <option value="10">Oktober</option>
                        <option value="11">November</option>
                        <option value="12">Desember</option>
                    </select>
                </div>
                <div id="kwitansi-list" class="table-container"></div>
            </div>
        </div>

        <div id="tab-identitas" class="tab-content active">
            <div class="card idn-preview-card">
                <h3 style="margin-top:0">${iconSvg("school", 17)} Identitas Satuan Pendidikan</h3>
                <div class="idn-preview-toolbar">
                    <label for="idn-tgl-uji">Pratinjau tercetak untuk tanggal:</label>
                    <input type="date" id="idn-tgl-uji" class="form-control" onchange="loadIdentitasPeriode()">
                    <button class="btn btn-secondary btn-sm" onclick="document.getElementById('idn-tgl-uji').value=new Date().toISOString().slice(0,10); loadIdentitasPeriode();">${iconSvg("refreshCw", 14)}<span>Hari ini</span></button>
                </div>
                <p id="idn-aktif-info" class="idn-preview-info"></p>
            </div>

            <div class="card idn-period-card">
                <div class="idn-card-header">
                    <h3 style="margin:0">${iconSvg("calendar", 17)} Daftar Periode Identitas (<span id="idn-count">0</span>)</h3>
                    <div class="idn-card-actions">
                        <button class="btn btn-outline-primary" onclick="changeArkasDatabase()" title="Pilih atau ubah lokasi database ARKAS">Ubah Lokasi Database ARKAS</button>
                        <button class="btn btn-primary btn-sm" onclick="resetIdentitasForm()">${iconSvg("plus", 14)} Tambah Identitas</button>
                    </div>
                </div>
                <div id="idn-list" class="table-container"></div>
            </div>

            <div class="card" id="idn-form-card" hidden>
                <h3 style="margin-top:0" id="idn-form-title">${iconSvg("edit", 17)} Periode Identitas</h3>
                <form id="form-identitas" onsubmit="event.preventDefault(); saveIdentitasPeriode();">
                    <div class="grid-2" style="margin-bottom:8px;">
                        <div class="form-group">
                            <label>Nama Periode / Label <span style="color:#94a3b8;font-weight:400">(opsional, mis. "TA 2025", "Setelah renaming")</span></label>
                            <input type="text" id="idn-label" placeholder="Contoh: Periode Kepala Sekolah Baru">
                        </div>
                        <div class="form-group">
                            <label>Status</label>
                            <select id="idn-active" class="form-control">
                                <option value="1">Aktif (dipakai untuk dokumen)</option>
                                <option value="0">Nonaktif (disimpan sebagai arsip)</option>
                            </select>
                        </div>
                    </div>
                    <div class="grid-2" style="margin-bottom:8px;">
                        <div class="form-group">
                            <label>Tanggal Awal Berlaku <span style="color:#dc2626">*</span></label>
                            <input type="date" id="idn-tanggal-awal" required oninput="updateIdentitasPreview()">
                        </div>
                        <div class="form-group">
                            <label>Tanggal Akhir Berlaku <span style="color:#94a3b8;font-weight:400">(kosong = masih berlaku)</span></label>
                            <input type="date" id="idn-tanggal-akhir" oninput="updateIdentitasPreview()">
                        </div>
                    </div>

                    <h4 style="margin:16px 0 8px 0; font-size:14px; color:#1e293b; border-bottom:1px solid #e2e8f0; padding-bottom:4px;">${iconSvg("landmark", 15)} Kop &amp; Surat</h4>
                    <div class="form-group">
                        <label>Nama Pemerintah Daerah / Yayasan (Baris ke-1)</label>
                        <input type="text" id="idn-pemda" oninput="updateIdentitasPreview()" placeholder="Contoh: PEMERINTAH KABUPATEN XYZ">
                    </div>
                    <div class="form-group">
                        <label>Nama Satuan Pendidikan (Baris ke-2)</label>
                        <input type="text" id="idn-sekolah" oninput="updateIdentitasPreview()" placeholder="Contoh: SDN 1 SUKAMAJU">
                    </div>
                    <div class="form-group">
                        <label>Alamat Lengkap dan Kontak (Baris ke-3)</label>
                        <textarea id="idn-alamat" rows="2" oninput="updateIdentitasPreview()" placeholder="Alamat lengkap sekolah..."></textarea>
                    </div>
                    <div class="form-group">
                        <label>Tempat Terbit Surat</label>
                        <input type="text" id="idn-tempat" oninput="updateIdentitasPreview()" placeholder="Contoh: Jember">
                    </div>
                    <div class="grid-2" style="margin-top:12px;">
                        <div class="form-group">
                            <label>Logo Pemerintah Daerah / Yayasan (Logo Kiri)</label>
                            <input type="file" id="idn-logo-pemda" accept="image/*" onchange="previewImage(this, 'idn-preview-logo-pemda'); updateIdentitasPreview();">
                            <div class="logo-preview-box" onclick="openLogoFull('idn-preview-logo-pemda')" title="Klik untuk melihat gambar penuh">
                                <img id="idn-preview-logo-pemda" src="#" alt="Preview Logo Pemda" class="logo-preview-img" style="display:none;">
                                <span class="logo-preview-placeholder">${iconSvg("image", 22)}<br>Belum ada logo</span>
                            </div>
                        </div>
                        <div class="form-group">
                            <label>Logo Satuan Pendidikan (Logo Kanan)</label>
                            <input type="file" id="idn-logo-sekolah" accept="image/*" onchange="previewImage(this, 'idn-preview-logo-sekolah'); updateIdentitasPreview();">
                            <div class="logo-preview-box" onclick="openLogoFull('idn-preview-logo-sekolah')" title="Klik untuk melihat gambar penuh">
                                <img id="idn-preview-logo-sekolah" src="#" alt="Preview Logo Sekolah" class="logo-preview-img" style="display:none;">
                                <span class="logo-preview-placeholder">${iconSvg("image", 22)}<br>Belum ada logo</span>
                            </div>
                        </div>
                    </div>

                    <h4 style="margin:16px 0 8px 0; font-size:14px; color:#1e293b; border-bottom:1px solid #e2e8f0; padding-bottom:4px;">${iconSvg("user", 15)} Pejabat Penanda Tangan</h4>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px;">
                        <div class="form-group">
                            <label>Nama Kepala Satuan Pendidikan</label>
                            <input type="text" id="idn-kepala" oninput="updateIdentitasPreview()">
                        </div>
                        <div class="form-group">
                            <label>NIP Kepala Satuan Pendidikan</label>
                            <input type="text" id="idn-nip-kepala" oninput="updateIdentitasPreview()">
                        </div>
                    </div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px;">
                        <div class="form-group">
                            <label>Nama Bendahara</label>
                            <input type="text" id="idn-bendahara" oninput="updateIdentitasPreview()">
                        </div>
                        <div class="form-group">
                            <label>NIP Bendahara</label>
                            <input type="text" id="idn-nip-bendahara" oninput="updateIdentitasPreview()">
                        </div>
                    </div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 15px;">
                        <div class="form-group">
                            <label>Nama Pengurus Barang</label>
                            <input type="text" id="idn-pengurus" oninput="updateIdentitasPreview()">
                        </div>
                        <div class="form-group">
                            <label>NIP Pengurus Barang</label>
                            <input type="text" id="idn-nip-pengurus" oninput="updateIdentitasPreview()">
                        </div>
                    </div>

                    <h4 style="margin:16px 0 8px 0; font-size:14px; color:#1e293b; border-bottom:1px solid #e2e8f0; padding-bottom:4px;">${iconSvg("eye", 15)} Pratinjau Kop Surat</h4>
                    <div id="idn-kop-preview" style="border:1px solid #cbd5e1; border-radius:8px; padding:14px 16px; background:#fff; text-align:center; font-family:Arial,Helvetica,sans-serif;">
                        <div style="display:flex; align-items:center; gap:14px;">
                            <img id="idn-kop-logo-pemda" src="#" style="display:none; max-height:56px; max-width:64px; object-fit:contain;">
                            <div style="flex:1;">
                                <div id="idn-kop-1" style="font-size:13px; font-weight:700; letter-spacing:0.5px; text-transform:uppercase;">NAMA PEMERINTAH DAERAH</div>
                                <div id="idn-kop-2" style="font-size:17px; font-weight:800; text-transform:uppercase;">NAMA SATUAN PENDIDIKAN</div>
                                <div id="idn-kop-alamat" style="font-size:11px; color:#334155; white-space:pre-wrap;">Alamat akan tampil di sini</div>
                            </div>
                            <img id="idn-kop-logo-sekolah" src="#" style="display:none; max-height:56px; max-width:64px; object-fit:contain;">
                        </div>
                        <div style="border-bottom:3px double #0f172a; margin-top:10px;"></div>
                        <div style="text-align:right; font-size:11px; color:#475569; margin-top:6px;">
                            <span id="idn-kop-periode">Periode: -</span> &nbsp;|&nbsp; Tempat surat: <span id="idn-kop-tempat">-</span><br>
                            Mengetahui, Kepala Satuan Pendidikan: <strong id="idn-kop-kepala">-</strong>
                        </div>
                    </div>

                    <div style="display:flex; gap:10px; margin-top:16px;">
                        <button type="submit" data-keyboard-action="save" class="btn btn-primary" style="flex:1; padding:12px 18px; font-weight:700;">${iconSvg("save", 15)} Simpan Identitas</button>
                        <button type="button" data-keyboard-action="cancel" class="btn btn-secondary" style="padding:12px 18px;" onclick="resetIdentitasForm({show:false})">Batal</button>
                    </div>
                </form>
            </div>
        </div>

        <div id="tab-master" class="tab-content">
            <div class="card">
                <h3 class="data-view-title">${iconSvg("book", 17)} Data Referensi Kegiatan</h3>
                <div class="scope-filter-toolbar">
                    <label for="master-scope-filter" style="font-size:12px;">Filter tahun / sumber dana:</label>
                    <select id="master-scope-filter" class="form-control" onchange="loadMasterKegiatan()" style="max-width:320px;">
                        <option value="all">Semua tahun / sumber dana</option>
                    </select>
                    <button id="btn-sync-master-arkas" class="btn btn-success" onclick="syncMasterKegiatanArkas()" title="Tambah dan perbarui kode kegiatan dari database ARKAS">Sinkron ARKAS</button>
                    <button class="btn btn-primary" onclick="exportMasterKegiatanExcel()" title="Ekspor referensi kegiatan yang sedang ditampilkan ke Excel">${iconSvg("download", 15)} Ekspor Excel</button>
                </div>
                <div id="master-sync-status" class="async-operation-status"></div>
                <div class="data-section-heading" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px;">
                    <h4 style="margin:0">Daftar Referensi Kegiatan Tersimpan (<span id="master-count">0</span>)</h4>
                </div>
                <div id="master-list" class="table-container"></div>
            </div>
        </div>

        <div id="tab-master-barang" class="tab-content">
            <div class="card">
                <h3 class="data-view-title">${iconSvg("package", 17)} Data Referensi Barang ARKAS</h3>
                <div class="scope-filter-toolbar">
                    <label for="barang-scope-filter" style="font-size:12px;">Filter tahun / sumber dana:</label>
                    <select id="barang-scope-filter" class="form-control" onchange="changeMasterBarangScope()" style="max-width:320px;">
                        <option value="all">Semua tahun / sumber dana</option>
                    </select>
                    <button class="btn btn-primary" onclick="switchTab('draft-rkas')">Buka Draft RKAS</button>
                    <button id="btn-sync-barang-arkas" class="btn btn-success" onclick="syncMasterBarangArkas()" title="Salin referensi barang dari database ARKAS ke database aplikasi">Sinkron ARKAS</button>
                    <button class="btn btn-primary" onclick="exportMasterBarangArkasExcel()" title="Ekspor referensi barang yang sedang ditampilkan ke Excel">${iconSvg("download", 15)} Ekspor Excel</button>
                </div>
                <div id="barang-sync-status" class="async-operation-status"></div>
                <div class="data-section-heading" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
                    <h4 style="margin:0">Daftar Referensi Barang Tersimpan (<span id="barang-count">0</span>)</h4>
                </div>
                <div id="barang-list" class="table-container"></div>
            </div>
        </div>

        <div id="tab-draft-rkas" class="tab-content">
            <div class="card">
                <div class="draft-rkas-toolbar">
                    <div class="draft-rkas-title">
                        <h3>${iconSvg("fileText", 17)} Draft RKAS</h3>
                        <p>Rencanakan belanja sesuai kebutuhan dan rapor pendidikan.</p>
                    </div>
                    <div class="draft-rkas-toolbar-controls">
                        <div class="draft-rkas-context-control">
                            <label for="draft-rkas-context-filter">Tahun / sumber dana / anggaran</label>
                            <select id="draft-rkas-context-filter" class="form-control" onchange="loadDraftRkas()">
                                <option value="">Pilih tahun / sumber dana / anggaran</option>
                            </select>
                        </div>
                        <button type="button" class="btn btn-secondary" onclick="showDraftRkasBospRecap()">Rekap BOSP</button>
                    </div>
                </div>
                <div class="draft-rkas-summary">
                    <div class="draft-rkas-stat">
                        <span>Pagu RKAS</span>
                        <strong id="draft-rkas-pagu">Rp0</strong>
                        <small id="draft-rkas-pagu-savings">Selisih Pagu: +Rp0</small>
                        <small id="draft-rkas-pagu-bku-warning" class="draft-rkas-pagu-warning" hidden></small>
                    </div>
                    <div class="draft-rkas-stat">
                        <span>Jumlah</span>
                        <strong id="draft-rkas-total">Rp0</strong>
                    </div>
                    <div class="draft-rkas-stat">
                        <span>Tahap 1</span>
                        <strong id="draft-rkas-stage-one">Rp0</strong>
                        <small id="draft-rkas-stage-one-warning" class="draft-rkas-stage-warning" hidden></small>
                    </div>
                    <div class="draft-rkas-stat">
                        <span>Tahap 2</span>
                        <strong id="draft-rkas-stage-two">Rp0</strong>
                        <small id="draft-rkas-stage-two-warning" class="draft-rkas-stage-warning" hidden></small>
                    </div>
                    <div class="draft-rkas-stat">
                        <span>Sisa Pagu</span>
                        <strong id="draft-rkas-remaining">Rp0</strong>
                    </div>
                </div>
                <div id="draft-rkas-list" class="draft-rkas-list">
                    <div style="padding:24px;text-align:center;color:#64748b;">Pilih konteks RKAS untuk mulai membuat draft.</div>
                </div>
                <div class="draft-rkas-save-actions">
                    <span>Shortcut: <kbd>Ctrl</kbd> + <kbd>S</kbd></span>
                    <div class="draft-rkas-save-action-buttons">
                        <button id="draft-rkas-export-button" class="btn btn-primary" onclick="exportDraftRkasExcel()" title="Ekspor Draft RKAS yang aktif ke Excel" disabled>${iconSvg("download", 15)} Ekspor Excel</button>
                        <button id="draft-rkas-save-button" class="btn btn-success" onclick="saveDraftRkas()">${iconSvg("save", 15)} Simpan Draft</button>
                    </div>
                </div>
            </div>
        </div>

<div id="tab-pajak" class="tab-content">
    <div class="card">
        <div class="view-heading-row" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
            <h3 style="margin:0">${iconSvg("fileText", 17)} Rekap Pajak</h3>
            <div id="pajak-stats" style="font-size:13px;font-weight:600;color:#475569;"></div>
        </div>
        <div class="scope-filter-toolbar">
            <label for="pajak-scope-filter" style="font-size:12px;">Filter tahun / sumber dana / anggaran:</label>
            <select id="pajak-scope-filter" class="form-control" onchange="loadRekapPajak()" style="max-width:420px;">
                <option value="all">Semua tahun / sumber dana / anggaran</option>
            </select>
            <label for="pajak-thp-filter" style="font-size:12px;">Tahap:</label>
            <select id="pajak-thp-filter" class="form-control" onchange="renderRekapPajak()" style="max-width:180px;" title="Tahap I: Januari–Juni; Tahap II: Juli–Desember">
                <option value="all">Semua tahap</option>
                <option value="1">Tahap 1</option>
                <option value="2">Tahap 2</option>
            </select>
            <label for="pajak-month-filter" style="font-size:12px;">Bulan:</label>
            <select id="pajak-month-filter" class="form-control" onchange="renderRekapPajak()" style="max-width:180px;">
                <option value="all">Semua bulan</option>
                <option value="1">Januari</option>
                <option value="2">Februari</option>
                <option value="3">Maret</option>
                <option value="4">April</option>
                <option value="5">Mei</option>
                <option value="6">Juni</option>
                <option value="7">Juli</option>
                <option value="8">Agustus</option>
                <option value="9">September</option>
                <option value="10">Oktober</option>
                <option value="11">November</option>
                <option value="12">Desember</option>
            </select>
            <button id="btn-sync-pajak-arkas" class="btn btn-success" onclick="syncArkas('pajak-scope-filter')">${iconSvg("refreshCw", 15)} Sinkron ARKAS</button>
        </div>
        <div id="pajak-sync-status" class="async-operation-status"></div>
        <div id="pajak-list" class="table-container">
            <div style="padding:24px;text-align:center;color:#64748b;">Pilih menu Rekap Pajak untuk membaca data dari ARKAS.</div>
        </div>
    </div>
</div>

<div id="tab-rkas" class="tab-content">
    <div class="card">
        <div class="view-heading-row" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
            <div>
                <h3 style="margin:0;">${iconSvg("book", 17)} Data RKAS</h3>
                <small style="color:#64748b;">Sinkronkan dari ARKAS untuk menyimpan anggaran dan rincian ke database aplikasi.</small>
            </div>
            <button id="btn-sync-rkas" class="btn btn-success" onclick="syncRkasData()">${iconSvg("refreshCw", 15)} Sinkron ARKAS</button>
        </div>
        <div id="rkas-sync-status" class="async-operation-status"></div>
        <div id="rkas-list" class="table-container">
            <div style="padding:24px;text-align:center;color:#64748b;">Klik "Sinkron ARKAS" untuk membaca data RKAS pada ARKAS.</div>
        </div>
        <div id="rkas-report"></div>
    </div>
</div>

<div id="tab-rekap" class="tab-content">
    <div class="card">
        <h3 style="margin-top:0">${iconSvg("trendingUp", 17)} Rekap Belanja</h3>
        
        <div class="scope-filter-toolbar" style="margin-top:12px;">
            <label>
                <select id="rekap-scope-filter" class="form-control" style="max-width:320px;" onchange="clearRekapSpjSelection()">
                    <option value="all">Semua tahun / sumber dana</option>
                </select>
            </label>
            <label style="display:flex; align-items:center; gap:8px;">
                <select id="rekap-thp-select" class="form-control" style="max-width:180px;" onchange="clearRekapSpjSelection()">
                    <option value="all">Semua Tahap</option>
                    <option value="1">Tahap 1</option>
                    <option value="2">Tahap 2</option>
                </select>
            </label>
            <button class="btn btn-primary" onclick="generateRekapTransaksi(false)">${iconSvg("search", 15)} Generate Data</button>
            <button class="btn" onclick="generateRekapTransaksi(true)">${iconSvg("chevronDown", 15)} Detail</button>
        </div>

        <div class="template-export-help">
            <div style="flex:1;">
                <strong>Butuh file rekap dalam bentuk excel?</strong><br>
                <small style="color:#666;">Copas "Kode Template" di bawah ini pada file excel template rekap (.xlsx) lalu upload melalui tombol di samping. Sistem akan mengganti "Kode Template" di dalam excel dengan jumlah rekap belanja Anda!.</small>
            </div>
            <input type="file" id="template-file" accept=".xlsx" style="font-size:0.9em;">
            <button class="btn btn-success" onclick="processTemplateExcel()">${iconSvg("download", 15)} Download Rekap</button>
        </div>

        <div id="rekap-result" style="margin-top:20px;"></div>
    </div>
</div>

        <div id="tab-rekening" class="tab-content">
            <div class="card">
                <h3 style="margin-top:0">${iconSvg("briefcase", 17)} Data Rekening Belanja</h3>
                <div class="rekening-import">
                    <h4>${iconSvg("download", 15)} Import Rekening dari Excel</h4>
                    <p>Gunakan file Excel dengan header: <strong>kode_rekening_belanja</strong>, <strong>nama_rekening_belanja</strong>, <strong>rekap_rekening_belanja</strong>, <strong>nilai_kapitalisasi_belanja</strong>.</p>
                    <div class="rekening-import-controls">
                        <input type="file" id="excelFileRekening" accept=".xlsx,.xls" style="font-size:12px;">
                        <button class="btn btn-primary btn-sm" onclick="importMasterRekeningBelanja()">Import Rekening</button>
                    </div>
                </div>

                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px;">
                    <h4 style="margin:0">Daftar Rekening Belanja Tersimpan (<span id="master-rekening-count">0</span>)</h4>
                </div>
                <div id="master-rekening-list" class="table-container"></div>
            </div>
        </div>
        </div><!-- /.app-shell -->
        </div><!-- /.main-area -->
    `;

  // Terapkan state lipatan sidebar & tab aktif sesuai state saat ini
  restoreSidebarState();
  switchTab(activeTab);

  setTimeout(() => {
    if (document.getElementById("update-status-container")) {
      initUpdateListeners();
    }
  }, 300);
}

// --- GLOBAL FUNCTIONS (UNTUK DIPANGGIL DARI HTML/TOMBOL) ---
window.switchTab = switchTab;
window.savePengaturan = savePengaturan;
window.uploadBKU = uploadBKU;
window.syncArkas = syncArkas;
window.syncRkasData = syncRkasData;
window.showRkasBudget = showRkasBudget;
window.setRkasReportView = setRkasReportView;
window.setRkasMonth = setRkasMonth;
window.setRkasStage = setRkasStage;
window.setRkasRecapPeriod = setRkasRecapPeriod;
window.loadDraftRkas = loadDraftRkas;
window.showDraftRkasBospRecap = showDraftRkasBospRecap;
window.setDraftRkasBospSchoolType = setDraftRkasBospSchoolType;
window.editDraftRkasBospRules = editDraftRkasBospRules;
window.updateDraftRkasBospComponent = updateDraftRkasBospComponent;
window.refreshDraftRkasBospComponentSubactivities =
  refreshDraftRkasBospComponentSubactivities;
window.updateDraftRkasBospSubactivity = updateDraftRkasBospSubactivity;
window.addDraftRkasBospComponent = addDraftRkasBospComponent;
window.removeDraftRkasBospComponent = removeDraftRkasBospComponent;
window.toggleDraftRkasBospSubactivities = toggleDraftRkasBospSubactivities;
window.cancelDraftRkasBospEdit = cancelDraftRkasBospEdit;
window.saveDraftRkasBospRules = saveDraftRkasBospRules;
window.addDraftRkasRow = addDraftRkasRow;
window.duplicateDraftRkasItem = duplicateDraftRkasItem;
window.populateDraftRkasBarangOptions = populateDraftRkasBarangOptions;
window.populateDraftRkasActivityOptions = populateDraftRkasActivityOptions;
window.populateDraftRkasUnitOptions = populateDraftRkasUnitOptions;
window.selectDraftRkasBarangFromInput = selectDraftRkasBarangFromInput;
window.selectDraftRkasSuggestion = selectDraftRkasSuggestion;
window.updateDraftRkasActivityInput = updateDraftRkasActivityInput;
window.updateDraftRkasUnit = updateDraftRkasUnit;
window.hideDraftRkasSuggestions = hideDraftRkasSuggestions;
window.handleDraftRkasSuggestionKeydown = handleDraftRkasSuggestionKeydown;
window.updateDraftRkasVolume = updateDraftRkasVolume;
window.updateDraftRkasUnitPrice = updateDraftRkasUnitPrice;
window.updateDraftRkasText = updateDraftRkasText;
window.updateDraftRkasCustomName = updateDraftRkasCustomName;
window.searchDraftRkas = searchDraftRkas;
window.removeDraftRkasItem = removeDraftRkasItem;
window.saveDraftRkas = saveDraftRkas;
window.exportDraftRkasExcel = exportDraftRkasExcel;
window.changeArkasDatabase = changeArkasDatabase;
window.syncMasterKegiatanArkas = syncMasterKegiatanArkas;
window.exportMasterKegiatanExcel = exportMasterKegiatanExcel;
window.syncMasterBarangArkas = syncMasterBarangArkas;
window.exportMasterBarangArkasExcel = exportMasterBarangArkasExcel;
window.copyMasterBarangValue = copyMasterBarangValue;
window.saveTransaksi = saveTransaksi;
window.generateKwitansi = generateKwitansi;
window.downloadKwitansi = downloadKwitansi;
window.openSpjPrintSettings = openSpjPrintSettings;
window.saveSpjPrintSettings = saveSpjPrintSettings;
window.printKwitansi = printKwitansi;
window.openSpjPrintPreview = openSpjPrintPreview;
window.previewKwitansi = previewKwitansi;
window.printCurrentSpjPreview = printCurrentSpjPreview;
window.navigateSpjPreview = navigateSpjPreview;
window.navigateSpjPreviewByOffset = navigateSpjPreviewByOffset;
window.setSpjPreviewAutoPrint = setSpjPreviewAutoPrint;
window.deleteMasterKegiatan = deleteMasterKegiatan;
window.deleteMasterKegiatanArkas = deleteMasterKegiatanArkas;
window.importMasterRekeningBelanja = importMasterRekeningBelanja;
window.openUpdateDetailPopup = openUpdateDetailPopup;
window.changeJenisBelanjaSpj = changeJenisBelanjaSpj;
window.addTandaTerimaRecipientRow = addTandaTerimaRecipientRow;
window.removeTandaTerimaRecipientRow = removeTandaTerimaRecipientRow;
window.saveUpdateDetail = saveUpdateDetail;
window.previewFotoKwitansi = previewFotoKwitansi;
window.closePopup = closePopup;
window.formatCurrencyID = formatCurrencyID;
window.showMessage = showMessage;
window.initApp = initApp;
window.loadPengaturan = loadPengaturan;
window.loadMasterKegiatan = loadMasterKegiatan;
window.loadMasterBarangArkas = loadMasterBarangArkas;
window.changeMasterBarangScope = changeMasterBarangScope;
window.loadKwitansiList = loadKwitansiList;
window.exportKwitansiListExcel = exportKwitansiListExcel;
window.renderKwitansiList = renderKwitansiList;
window.loadRekapPajak = loadRekapPajak;
window.renderRekapPajak = renderRekapPajak;
window.generateRekapTransaksi = generateRekapTransaksi;
window.renderRekapTransaksi = renderRekapTransaksi;
window.renderBKUResult = renderBKUResult;
window.renderMasterKegiatan = renderMasterKegiatan;
window.renderMasterBarangArkas = renderMasterBarangArkas;
window.loadDataBKU = loadDataBKU;
window.toggleBkuSelection = toggleBkuSelection;
window.setBkuVisibleSelection = setBkuVisibleSelection;
window.deleteSelectedTransaksi = deleteSelectedTransaksi;
window.previewImage = previewImage;
window.openLogoFull = openLogoFull;
window.updatePemdaPreview = updatePemdaPreview;
window.saveDataPemda = saveDataPemda;
// Identitas Satuan Pendidikan per periode (menu terpadu kop+surat+pejabat)
window.loadIdentitasPeriode = loadIdentitasPeriode;
window.renderIdentitasPeriodeList = renderIdentitasPeriodeList;
window.resetIdentitasForm = resetIdentitasForm;
window.editIdentitasPeriode = editIdentitasPeriode;
window.duplicateIdentitasPeriode = duplicateIdentitasPeriode;
window.deleteIdentitasPeriode = deleteIdentitasPeriode;
window.saveIdentitasPeriode = saveIdentitasPeriode;
window.updateIdentitasPreview = updateIdentitasPreview;
window.openManualBKUForm = openManualBKUForm;
window.deleteMasterRekening = deleteMasterRekening;
window.loadDataPemda = loadDataPemda;
window.downloadKwitansi = downloadKwitansi;
window.downloadBAST = downloadBAST;
window.deleteMasterKegiatan = deleteMasterKegiatan;
window.deleteMasterKegiatanArkas = deleteMasterKegiatanArkas;
window.deleteExistingFoto = deleteExistingFoto;
window.deleteTransaksi = deleteTransaksi;
window.updateBhpFileList = updateBhpFileList;
window.resetBhpSelection = resetBhpSelection;
window.extractBHP = extractBHP;
window.applyBhpToBKU = applyBhpToBKU;
window.resetBkuSelection = resetBkuSelection;
window.openManualBKUForm = openManualBKUForm;
window.addManualUraianRow = addManualUraianRow;
window.renderMasterRekeningBelanja = renderMasterRekeningBelanja;
window.saveManualBKU = saveManualBKU;
window.showToast = showToast;
window.initUpdateListeners = initUpdateListeners;
window.checkForUpdates = checkForUpdates;
window.restartAndInstall = restartAndInstall;
window.processTemplateExcel = processTemplateExcel;
window.clearRekapSpjSelection = clearRekapSpjSelection;
window.setRekapSpjSelection = setRekapSpjSelection;
window.updateRekapSpjSelectionCount = updateRekapSpjSelectionCount;
window.exportRekapBelanjaSpjExcel = exportRekapBelanjaSpjExcel;
