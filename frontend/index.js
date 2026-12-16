const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  protocol,
  safeStorage,
} = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { randomBytes, randomUUID } = require("crypto");
const { spawn, spawnSync, execFile } = require("child_process");
const http = require("http");
const { autoUpdater } = require("electron-updater");
const log = require("electron-log");
const {
  readArkasActivities,
  readArkasActivityContexts,
  readArkasReferenceBarang,
  readArkasBudget,
  readArkasContexts,
  readArkasTaxRecap,
  readArkasTransactions,
} = require("./arkasReader.cjs");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "spj-pdf",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// ===================== SATU FILE LOG: app.log (WAJIB) =====================
// Semua kejadian frontend (main process Electron + renderer) dan backend
// (child_process FastAPI) tercatat pada satu file yang sama: app.log.
// Lokasi disamakan dengan backend (database.py):
//   - Windows packaged : %LOCALAPPDATA%\AplikasiSPJ\app.log
//   - development      : <repo>/backend/app.log
function resolveAppLogPath() {
  // Samakan lokasi log Electron dengan backend, lalu caller menyiapkan foldernya.
  if (
    process.platform === "win32" &&
    app.isPackaged &&
    process.env.LOCALAPPDATA
  ) {
    return path.join(process.env.LOCALAPPDATA, "AplikasiSPJ", "app.log");
  }
  return path.join(__dirname, "..", "backend", "app.log");
}

// Muncul di app.log untuk memastikan revisi kode yang berjalan.
const BACKEND_LIFECYCLE_REV = "2026-11-17-zombie-fix-r2";

let APP_LOG_PATH = null;
try {
  APP_LOG_PATH = resolveAppLogPath();
  fs.mkdirSync(path.dirname(APP_LOG_PATH), { recursive: true });
} catch (e) {
  // fallback ke electron-log default bila path utama tidak bisa dibuat
  APP_LOG_PATH = path.join(app.getPath("logs") || os.tmpdir(), "app.log");
  try {
    fs.mkdirSync(path.dirname(APP_LOG_PATH), { recursive: true });
  } catch (e2) {}
}

log.transports.file.level = "info";
log.transports.file.maxSize = 10 * 1024 * 1024; // 10 MB rotasi
log.transports.file.format = "[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}";
try {
  log.transports.file.resolvePathFn = () => APP_LOG_PATH;
} catch (e) {}

function writeAppLog(level, source, message) {
  // Tulis ke file bersama, logger Electron, dan konsol untuk debugging.
  const line = `[${new Date().toISOString()}] [${String(level).toUpperCase()}] [${source}] ${message}`;
  if (APP_LOG_PATH) {
    try {
      fs.appendFileSync(APP_LOG_PATH, line + os.EOL);
    } catch (e) {}
  }
  try {
    if (level === "error") log.error(`[${source}] ${message}`);
    else if (level === "warn") log.warn(`[${source}] ${message}`);
    else log.info(`[${source}] ${message}`);
  } catch (e) {}
  try {
    console[level === "warn" ? "warn" : level](line);
  } catch (e) {}
}

writeAppLog(
  "info",
  "frontend-main",
  `=== Aplikasi SPJ BOSP v${app.getVersion()} dimulai (rev ${BACKEND_LIFECYCLE_REV}, log: ${APP_LOG_PATH}) ===`,
);

// Capture unexpected errors in the main process to aid debugging
process.on("uncaughtException", (err) => {
  const msg = err && err.stack ? err.stack : String(err);
  writeAppLog("error", "frontend-main", `Uncaught Exception: ${msg}`);
  stopBackend().finally(() => app.exit(1));
});

process.on("unhandledRejection", (reason) => {
  writeAppLog(
    "error",
    "frontend-main",
    `Unhandled Rejection: ${reason && reason.stack ? reason.stack : reason}`,
  );
});

// Teruskan log dari renderer (frontend) supaya ikut tercatat di app.log
ipcMain.handle("renderer-log", (_evt, payload) => {
  try {
    const level = payload && payload.level ? payload.level : "info";
    const msg = payload && payload.message ? String(payload.message) : "";
    writeAppLog(level, "frontend-renderer", msg);
  } catch (e) {}
  return true;
});

ipcMain.handle("get-app-version", () => {
  return app.getVersion();
});

let pyProcess = null;
let mainWindow = null;
const spjPreviewPdfs = new Map();
let backendShutdownPromise = null;
let backendShutdownComplete = false;
let backendShutdownInProgress = false;
// Mencegah loop startup menjalankan backend baru saat aplikasi menutup.
let isQuitting = false;

// Mematikan backend secara sinkron bila stopBackend() belum sempat selesai.
function killBackendSync() {
  const backend = pyProcess;
  if (!backend || !backend.pid) return;
  writeAppLog(
    "warn",
    "frontend-main",
    `killBackendSync (rev ${BACKEND_LIFECYCLE_REV}): backend pid=${backend.pid} masih hidup saat quit/exit, dimatikan paksa`,
  );
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(backend.pid), "/f", "/t"], {
        windowsHide: true,
      });
    } else if (backend.exitCode === null && backend.signalCode === null) {
      backend.kill("SIGKILL");
    }
  } catch (e) {}
}
process.on("exit", killBackendSync);
app.on("quit", killBackendSync);

// ===================== DYNAMIC PORT (child_process) =====================
// Backend FastAPI dijalankan lewat child_process dan TIDAK lagi dipatok di port
// 8000, supaya tidak bentrok dengan aplikasi lain / instance sebelumnya.
let backendPort = 0;
let backendApiToken = "";
let databaseEncryptionKey = "";
let backendStartupError = null;
let startupProgress = 0;

function setStartupStatus(
  title,
  detail = "",
  progress = startupProgress,
  state = "loading",
) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (Number.isFinite(progress)) {
    startupProgress = Math.max(
      startupProgress,
      Math.min(100, Math.max(0, Math.round(progress))),
    );
  }
  mainWindow.webContents.send("startup-status", {
    title,
    detail,
    progress: startupProgress,
    state,
  });
}

const net = require("net");

function getRandomPort() {
  // Minta port bebas dari OS lalu tutup server sementara sebelum backend dimulai.
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function getBackendBaseUrl() {
  // backendPort = 0 berarti child_process belum siap -> kembalikan string kosong
  // agar renderer (ensureBackendReady) melakukan retry, BUKAN mengembalikan URL port 0.
  if (!backendPort) return "";
  return `http://127.0.0.1:${backendPort}`;
}
// =========================================================================

autoUpdater.logger = log;
autoUpdater.logger.transports.file.level = "info";
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = false;
/* ===================== STOP BACKEND ===================== */
function stopBackend() {
  if (backendShutdownPromise) return backendShutdownPromise;
  if (!pyProcess) {
    backendPort = 0;
    return Promise.resolve();
  }

  const backend = pyProcess;
  const pid = backend.pid;
  backendShutdownPromise = new Promise((resolve) => {
    const finish = (error) => {
      if (pyProcess === backend) {
        pyProcess = null;
        backendPort = 0;
      }
      if (error) {
        writeAppLog(
          "error",
          "frontend-main",
          `Gagal menghentikan backend (pid=${pid}): ${error.message || error}`,
        );
      } else {
        writeAppLog(
          "info",
          "frontend-main",
          `Backend child_process dihentikan (pid=${pid})`,
        );
      }
      resolve();
    };

    if (process.platform === "win32") {
      // Tunggu taskkill selesai supaya proses turunan backend ikut berhenti
      // sebelum Electron keluar.
      execFile(
        "taskkill",
        ["/pid", String(pid), "/f", "/t"],
        { windowsHide: true },
        (error) => finish(error),
      );
      return;
    }

    if (backend.exitCode !== null || backend.signalCode !== null) {
      finish();
      return;
    }

    const forceKillTimer = setTimeout(() => {
      if (backend.exitCode === null && backend.signalCode === null) {
        backend.kill("SIGKILL");
      }
    }, 5000);
    forceKillTimer.unref();
    backend.once("exit", () => {
      clearTimeout(forceKillTimer);
      finish();
    });

    try {
      backend.kill("SIGTERM");
    } catch (error) {
      clearTimeout(forceKillTimer);
      finish(error);
    }
  }).finally(() => {
    backendShutdownPromise = null;
  });
  return backendShutdownPromise;
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    isQuitting = true;
    stopBackend().finally(() => app.quit());
  });
}
/* ======================================================= */

/* ===================== WAIT BACKEND ===================== */
function waitForBackend(url, timeout = 20000) {
  // Ulangi health check sampai backend menjawab atau batas waktu terlampaui.
  return new Promise((resolve, reject) => {
    const start = Date.now();
    let lastWaitLog = 0;

    const check = () => {
      if (pyProcess && pyProcess.exitCode !== null) {
        reject(
          new Error(
            `Backend child_process berhenti sebelum siap (code=${pyProcess.exitCode})`,
          ),
        );
        return;
      }

      const elapsed = Date.now() - start;
      if (elapsed - lastWaitLog >= 30000) {
        lastWaitLog = elapsed;
        setStartupStatus(
          "Menyiapkan layanan aplikasi",
          `Pemeriksaan database dan layanan lokal masih berlangsung (${Math.floor(elapsed / 1000)} detik).`,
        );
        writeAppLog(
          "info",
          "frontend-main",
          `Backend masih inisialisasi; health check belum siap (${Math.floor(elapsed / 1000)} detik).`,
        );
      }

      let settled = false;
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          if (settled) return;
          settled = true;
          resolve();
        } else {
          retry();
        }
      });

      req.on("error", retry);
      req.setTimeout(2000, () => {
        req.destroy();
        retry();
      });

      function retry() {
        if (settled) return;
        settled = true;
        if (Date.now() - start > timeout) {
          reject(new Error("Backend tidak siap"));
        } else {
          setTimeout(check, 500);
        }
      }
    };

    check();
  });
}

/* ======================================================= */

/* ===================== START BACKEND ===================== */
// Backend HANYA dijalankan sebagai child_process dengan port dinamis.
// Tidak ada lagi "servis localhost" statis (port 8000) — jika port dinamis
// gagal diperoleh, proses dihentikan dengan pesan error yang jelas di app.log.
async function spawnBackendOnPort(port) {
  if (isQuitting) {
    throw new Error("Aplikasi sedang ditutup, backend tidak dijalankan.");
  }
  // Pilih executable sesuai mode, teruskan konfigurasi, lalu sambungkan log proses.
  const isDev = !app.isPackaged;

  const pyPath = isDev
    ? path.join(__dirname, "..", "backend", "main.py")
    : path.join(process.resourcesPath, "backend", "main.exe");

  const pythonCmd = process.platform === "win32" ? "python" : "python3";

  backendPort = port;

  const env = {
    ...process.env,
    PYTHON_ENV: isDev ? "development" : "production",
    PORT: String(backendPort),
    SPJ_API_TOKEN: backendApiToken,
    SPJ_DATABASE_KEY: databaseEncryptionKey,
    // Satu file log bersama frontend & renderer — WAJIB mencatat semua kejadian
    SPJ_LOG_FILE: APP_LOG_PATH,
  };

  writeAppLog(
    "info",
    "frontend-main",
    `Spawn backend child_process (${isDev ? "Development" : "Production"}): ${isDev ? pythonCmd + " " + pyPath : pyPath} pada port dinamis ${backendPort}`,
  );

  pyProcess = isDev
    ? spawn(pythonCmd, [pyPath], { env, stdio: "pipe", detached: false })
    : spawn(pyPath, [], { env, stdio: "pipe", detached: false });

  let backendStdoutTail = "";
  let backendStderrTail = "";

  pyProcess.on("error", (err) => {
    writeAppLog(
      "error",
      "frontend-main",
      `Gagal menjalankan backend: ${err.message || err}`,
    );
  });

  // Pantau proses anak agar kita tahu kalau backend mati mendadak
  // (mis. Python tidak terinstall / crash saat startup).
  pyProcess.on("exit", (code, signal) => {
    writeAppLog(
      code === 0 || code === null ? "info" : "error",
      "frontend-main",
      `Backend child_process berhenti (code=${code}, signal=${signal})`,
    );
  });

  pyProcess.on("close", (code) => {
    if (code === 0) return;
    const output = [
      backendStdoutTail && `stdout:\n${backendStdoutTail}`,
      backendStderrTail && `stderr:\n${backendStderrTail}`,
    ].filter(Boolean);
    if (output.length) {
      writeAppLog("error", "backend-child-output", output.join("\n"));
    }
  });

  // stdout/stderr pipe WAJIB dikonsumsi di dev maupun production supaya pipe
  // tidak penuh dan proses Python tidak terblokir. Karena backend sudah
  // mencatat semuanya ke app.log (logging + tee stdout/stderr), di sini pipe
  // hanya diteruskan ke konsol untuk debugging — bukan sebagai sumber log.
  if (pyProcess.stdout) {
    pyProcess.stdout.on("data", (data) => {
      backendStdoutTail = `${backendStdoutTail}${data.toString()}`.slice(
        -12000,
      );
      console.log(`[backend] ${data.toString()}`);
    });
  }
  if (pyProcess.stderr) {
    pyProcess.stderr.on("data", (data) => {
      backendStderrTail = `${backendStderrTail}${data.toString()}`.slice(
        -12000,
      );
      console.error(`[backend] ${data.toString()}`);
    });
  }
}

async function startPythonBackend() {
  // Ulangi pemilihan port dan startup jika backend gagal mencapai health endpoint.
  const MAX_PORT_ATTEMPTS = 3;
  const BACKEND_STARTUP_TIMEOUT_MS = 5 * 60 * 1000;

  for (let attempt = 1; attempt <= MAX_PORT_ATTEMPTS; attempt++) {
    if (isQuitting) {
      throw new Error("Aplikasi sedang ditutup, backend tidak dijalankan.");
    }
    let port;
    try {
      port = await getRandomPort();
    } catch (e) {
      // TIDAK ada fallback ke port 8000 — servis localhost statis sudah ditiadakan.
      writeAppLog(
        "error",
        "frontend-main",
        `Gagal mendapat port dinamis (percobaan ${attempt}): ${e.message || e}`,
      );
      continue;
    }

    await spawnBackendOnPort(port);

    try {
      setStartupStatus(
        "Membuka database",
        "Backend sedang memeriksa database dan menjalankan layanan aplikasi.",
        45,
      );
      await waitForBackend(
        `${getBackendBaseUrl()}/health`,
        BACKEND_STARTUP_TIMEOUT_MS,
      );
      writeAppLog(
        "info",
        "frontend-main",
        `Backend siap di http://127.0.0.1:${port}`,
      );
      setStartupStatus(
        "Database dan layanan siap",
        "Menyiapkan tampilan utama aplikasi.",
        75,
      );
      return;
    } catch (e) {
      const backendStillRunning = pyProcess && pyProcess.exitCode === null;
      writeAppLog(
        "error",
        "frontend-main",
        `Backend tidak siap pada port ${port} (percobaan ${attempt}/${MAX_PORT_ATTEMPTS}): ${e.message || e}. Detail penyebab ada di app.log (output child_process).`,
      );
      await stopBackend();
      if (backendStillRunning) {
        throw new Error(
          "Backend masih berjalan tetapi belum siap setelah 5 menit. Periksa output backend di app.log.",
        );
      }
    }
  }

  throw new Error(
    "Backend child_process gagal berjalan pada port dinamis setelah beberapa percobaan. Periksa app.log.",
  );
}
/* ======================================================= */

/* ===================== SET LOCALE ===================== */
app.commandLine.appendSwitch("lang", "id-ID");
/* ===================================================== */

function getStartupPagePath() {
  return app.isPackaged
    ? path.join(__dirname, "dist", "startup.html")
    : path.join(__dirname, "public", "startup.html");
}

async function createWindow() {
  const version = app.getVersion();

  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    title: `Aplikasi SPJ BOSP v${version}`,
    icon: path.join(__dirname, "assets", "logo.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      plugins: true,
    },
  });
  mainWindow = win;
  win.center();
  win.on("page-title-updated", (e) => e.preventDefault());

  win.once("ready-to-show", () => {
    win.maximize();
    win.show();
  });

  // Backend memakai port dinamis, jadi CSP perlu mengizinkan koneksi ke localhost.
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [
          "default-src 'self' chrome: chrome-extension: 'unsafe-inline' 'unsafe-eval'; " +
            "script-src 'self' chrome: chrome-extension: 'unsafe-inline' 'unsafe-eval'; " +
            "frame-src 'self' blob: spj-pdf:; " +
            "object-src 'self' spj-pdf:; " +
            "worker-src 'self' blob:; " +
            "img-src 'self' data: blob: http://127.0.0.1:* file:; " +
            "connect-src 'self' http://127.0.0.1:* https://api.github.com https://github.com https://objects.githubusercontent.com; " +
            "style-src 'self' chrome: chrome-extension: 'unsafe-inline';",
        ],
      },
    });
  });

  win.webContents.on(
    "console-message",
    (_event, level, message, line, sourceId) => {
      const lvl = level >= 3 ? "error" : level === 2 ? "warn" : "info";
      writeAppLog(lvl, "frontend-renderer", `${message} (${sourceId}:${line})`);
    },
  );
  win.webContents.on(
    "did-fail-load",
    (_e, errorCode, errorDescription, validatedURL) => {
      writeAppLog(
        "error",
        "frontend-main",
        `Gagal memuat halaman ${validatedURL}: ${errorCode} ${errorDescription}`,
      );
    },
  );
  win.webContents.on("render-process-gone", (_e, details) => {
    writeAppLog(
      "error",
      "frontend-main",
      `Renderer process gone: ${JSON.stringify(details)}`,
    );
  });
  win.webContents.on("preload-error", (_e, preloadPath, error) => {
    writeAppLog(
      "error",
      "frontend-main",
      `Preload error (${preloadPath}): ${error.message || error}`,
    );
  });

  const startupPath = getStartupPagePath();
  writeAppLog(
    "info",
    "frontend-main",
    `Memuat layar startup dari ${startupPath}`,
  );
  await win.loadFile(startupPath);
  return win;
}

async function loadMainRenderer(win) {
  try {
    writeAppLog(
      "info",
      "frontend-main",
      "Verifikasi akhir kesiapan backend child_process...",
    );
    const backendBaseUrl = getBackendBaseUrl();
    if (!backendBaseUrl) {
      throw backendStartupError || new Error("Backend belum siap.");
    }
    setStartupStatus(
      "Memeriksa kesiapan layanan",
      "Memastikan database dan backend siap digunakan.",
      85,
    );
    await waitForBackend(`${backendBaseUrl}/health`, 5000);
    setStartupStatus(
      "Persiapan selesai",
      "Layanan siap. Membuka tampilan utama aplikasi.",
      100,
    );
    writeAppLog("info", "frontend-main", `Backend siap, memuat UI renderer`);
  } catch (e) {
    backendStartupError = e;
    writeAppLog(
      "error",
      "frontend-main",
      `Backend gagal start: ${e.message || e}`,
    );
    setStartupStatus(
      "Backend gagal dijalankan",
      `${e.message || e}\n\nPeriksa log aplikasi: ${APP_LOG_PATH}`,
      undefined,
      "error",
    );
    return;
  }

  setStartupStatus(
    "Membuka aplikasi",
    "Layanan siap. Memuat menu dan data aplikasi.",
    100,
  );

  const isDev = !app.isPackaged;
  try {
    if (isDev) {
      // Vite hanya dipakai untuk pengembangan; paket produksi memuat file lokal.
      writeAppLog(
        "info",
        "frontend-main",
        "Mode dev: memuat renderer dari Vite (http://localhost:5173)",
      );
      await win.loadURL("http://localhost:5173");
      win.webContents.openDevTools();
    } else {
      const indexPath = path.join(__dirname, "dist", "index.html");
      writeAppLog(
        "info",
        "frontend-main",
        `Production: memuat renderer dari file ${indexPath}`,
      );
      await win.loadFile(indexPath);
    }
  } catch (e) {
    writeAppLog(
      "error",
      "frontend-main",
      `Gagal memuat tampilan utama: ${e.message || e}`,
    );
    try {
      await win.loadFile(getStartupPagePath());
    } catch (startupError) {
      writeAppLog(
        "error",
        "frontend-main",
        `Gagal menampilkan layar error startup: ${startupError.message || startupError}`,
      );
      dialog.showErrorBox(
        "Aplikasi SPJ BOSP gagal dimulai",
        `Tampilan utama dan layar status tidak dapat dimuat.\n\nPeriksa log aplikasi: ${APP_LOG_PATH}`,
      );
      return;
    }
    setStartupStatus(
      "Tampilan utama gagal dimuat",
      `${e.message || e}\n\nPeriksa log aplikasi: ${APP_LOG_PATH}`,
      undefined,
      "error",
    );
    return;
  }

  if (app.isPackaged) {
    setTimeout(() => {
      autoUpdater.checkForUpdates();
    }, 3000);
  }
}

/* ===================== UPDATER EVENTS (IPC) ===================== */
// Bagian ini menghubungkan logika Frontend (UI) dengan Backend Electron

// 1. Menerima perintah "Cek Update" dari tombol di UI
ipcMain.on("check-for-updates", () => {
  if (!app.isPackaged) {
    if (mainWindow) {
      mainWindow.webContents.send(
        "update-error",
        "Update hanya bisa dicek di aplikasi hasil install (.exe)",
      );
    }
    return;
  }

  autoUpdater.checkForUpdates();
});

// 2. Menerima perintah "Restart" dari tombol di UI
ipcMain.on("restart-app", () => {
  autoUpdater.quitAndInstall();
});

ipcMain.on("restart-application", () => {
  app.relaunch();
  app.quit();
});

// 3. Mengirim status ke UI saat update tersedia
autoUpdater.on("update-available", (info) => {
  if (mainWindow) mainWindow.webContents.send("update-available", info);
});

// 4. Mengirim status ke UI saat TIDAK ada update
autoUpdater.on("update-not-available", (info) => {
  if (mainWindow) mainWindow.webContents.send("update-not-available", info);
});

// 5. MENGIRIM DATA PROGRESS DOWNLOAD (Persen & Kecepatan)
autoUpdater.on("download-progress", (progressObj) => {
  if (mainWindow) mainWindow.webContents.send("download-progress", progressObj);
});

// 6. Memberitahu UI bahwa download selesai
autoUpdater.on("update-downloaded", (info) => {
  if (mainWindow) mainWindow.webContents.send("update-downloaded", info);
});

// 7. Mengirim pesan Error ke UI
autoUpdater.on("error", (err) => {
  if (mainWindow) mainWindow.webContents.send("update-error", err.toString());
});

ipcMain.handle("is-dev", () => !app.isPackaged);

// BUGFIX: renderer tidak boleh lagi hardcode port 8000. Main process yang
// memiliki informasi child_process, jadi expose base URL backend via IPC.
ipcMain.handle("get-backend-url", (event) => {
  assertTrustedRenderer(event);
  return getBackendBaseUrl();
});
ipcMain.handle("get-backend-token", (event) => {
  assertTrustedRenderer(event);
  if (!backendApiToken) {
    throw new Error("Token API backend belum tersedia.");
  }
  return backendApiToken;
});

ipcMain.handle("get-printers", async (event) => {
  assertTrustedRenderer(event);
  return event.sender.getPrintersAsync();
});

ipcMain.handle("create-spj-preview-pdf", async (event, pdfData) => {
  assertTrustedRenderer(event);
  if (event.sender !== mainWindow?.webContents) {
    throw new Error("Jendela utama untuk preview SPJ tidak tersedia.");
  }
  if (!(pdfData instanceof ArrayBuffer) && !ArrayBuffer.isView(pdfData)) {
    throw new Error("Data PDF preview SPJ tidak valid.");
  }

  const bytes = ArrayBuffer.isView(pdfData)
    ? Buffer.from(pdfData.buffer, pdfData.byteOffset, pdfData.byteLength)
    : Buffer.from(pdfData);
  if (bytes.length < 5 || bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("Data preview SPJ bukan dokumen PDF yang valid.");
  }

  const id = randomUUID();
  spjPreviewPdfs.set(id, { bytes, webContentsId: event.sender.id });
  return { id, url: `spj-pdf://preview/${id}.pdf` };
});

ipcMain.handle("remove-spj-preview-pdf", (event, id) => {
  assertTrustedRenderer(event);
  const preview = spjPreviewPdfs.get(String(id));
  if (!preview) return false;
  if (preview.webContentsId !== event.sender.id) {
    throw new Error("Tidak diizinkan menghapus file preview SPJ ini.");
  }
  spjPreviewPdfs.delete(String(id));
  return true;
});

function withTimeout(promise, timeoutMs, message) {
  let timeoutId;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeoutId));
}

ipcMain.handle("print-spj-html", async (event, printHtml, printerName) => {
  assertTrustedRenderer(event);
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    event.sender !== mainWindow.webContents
  ) {
    throw new Error("Jendela utama untuk mencetak SPJ tidak tersedia.");
  }
  if (
    typeof printHtml !== "string" ||
    !printHtml.startsWith("<!doctype html>") ||
    printHtml.length === 0
  ) {
    throw new Error("Dokumen SPJ untuk dicetak tidak valid.");
  }

  const selectedPrinter = String(printerName || "");
  const printers = await withTimeout(
    event.sender.getPrintersAsync(),
    10_000,
    "Daftar printer tidak merespons.",
  );
  if (
    selectedPrinter &&
    !printers.some((printer) => printer.name === selectedPrinter)
  ) {
    throw new Error("Printer yang dipilih tidak lagi tersedia.");
  }

  const printDirectory = fs.mkdtempSync(
    path.join(app.getPath("temp"), "spj-print-"),
  );
  const htmlPath = path.join(printDirectory, "dokumen.html");
  let printWindow = null;
  try {
    fs.writeFileSync(htmlPath, printHtml, "utf8");
    printWindow = new BrowserWindow({
      show: false,
      parent: mainWindow,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    await withTimeout(
      printWindow.loadFile(htmlPath),
      30_000,
      "Dokumen cetak tidak selesai dimuat dalam 30 detik.",
    );
    await withTimeout(
      printWindow.webContents.executeJavaScript(
        "Promise.all(Array.from(document.images, image => image.decode()))",
      ),
      30_000,
      "Gambar dokumen cetak tidak selesai disiapkan.",
    );

    writeAppLog(
      "info",
      "frontend-main",
      "print-spj-html: mengirim job ke printer.",
    );
    await withTimeout(
      new Promise((resolve, reject) => {
        printWindow.webContents.print(
          {
            silent: true,
            printBackground: true,
            marginsType: 0,
            scaleFactor: 100,
            pagesPerSheet: 1,
            headerFooterEnabled: false,
            ...(selectedPrinter ? { deviceName: selectedPrinter } : {}),
          },
          (success, failureReason) => {
            if (success) resolve();
            else
              reject(
                new Error(
                  failureReason || "Gagal mengirim PDF SPJ ke printer.",
                ),
              );
          },
        );
      }),
      60_000,
      "Printer tidak merespons dalam 60 detik. Periksa antrean printer sebelum mencoba lagi.",
    );
    writeAppLog(
      "info",
      "frontend-main",
      "print-spj-html: job diterima printer.",
    );
  } catch (error) {
    writeAppLog(
      "error",
      "frontend-main",
      `print-spj-html gagal: ${error.message || error}`,
    );
    throw error;
  } finally {
    if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
    try {
      fs.unlinkSync(htmlPath);
      fs.rmdirSync(printDirectory);
    } catch (error) {
      writeAppLog(
        "warn",
        "frontend-main",
        `Gagal membersihkan berkas sementara cetak SPJ: ${error.message || error}`,
      );
    }
  }
});

const arkasDatabaseSettingsPath = () =>
  path.join(app.getPath("userData"), "arkas-database.json");

function readArkasDatabaseSettings() {
  const settingsPath = arkasDatabaseSettingsPath();
  if (!fs.existsSync(settingsPath)) return null;
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  if (
    !settings ||
    typeof settings.path !== "string" ||
    !path.isAbsolute(settings.path)
  ) {
    throw new Error("Pengaturan lokasi database ARKAS tidak valid.");
  }
  return settings;
}

function saveArkasDatabasePath(databasePath) {
  const settingsPath = arkasDatabaseSettingsPath();
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(
    settingsPath,
    JSON.stringify({ path: path.resolve(databasePath) }, null, 2),
    "utf8",
  );
}

async function selectArkasDatabase(currentPath) {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: "Pilih database ARKAS",
    ...(currentPath ? { defaultPath: currentPath } : {}),
    properties: ["openFile"],
    filters: [
      { name: "Database SQLite", extensions: ["db", "sqlite", "sqlite3"] },
      { name: "Semua file", extensions: ["*"] },
    ],
  });
  return selection.canceled ? null : selection.filePaths[0] || null;
}

async function readAndRememberArkasDatabase(databasePath, filters) {
  const result = await readArkasTransactions(
    databasePath,
    filters || new Date().getFullYear(),
  );
  saveArkasDatabasePath(databasePath);
  writeAppLog(
    "info",
    "frontend-main",
    `Database ARKAS dibaca dalam mode read-only; ditemukan ${result.returned} transaksi BPU.`,
  );
  return {
    canceled: false,
    sourceName: path.basename(databasePath),
    ...result,
  };
}

ipcMain.handle("get-arkas-database-info", (event) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  if (!settings) {
    return { configured: false, available: false, sourceName: "" };
  }
  return {
    configured: true,
    available: fs.existsSync(settings.path),
    sourceName: path.basename(settings.path),
  };
});

ipcMain.handle("select-arkas-database", async (event) => {
  assertTrustedRenderer(event);
  const selectedPath = await selectArkasDatabase();
  if (!selectedPath) return { canceled: true };

  const stats = fs.statSync(selectedPath);
  if (!stats.isFile()) {
    throw new Error("Path yang dipilih bukan file database ARKAS.");
  }
  await readArkasTransactions(selectedPath, new Date().getFullYear());
  saveArkasDatabasePath(selectedPath);
  writeAppLog(
    "info",
    "frontend-main",
    `Lokasi database ARKAS disimpan: ${path.basename(selectedPath)}.`,
  );
  return {
    canceled: false,
    configured: true,
    available: true,
    sourceName: path.basename(selectedPath),
  };
});

ipcMain.handle("read-arkas-transactions", async (event, filters) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  let databasePath = settings?.path;
  if (!databasePath || !fs.existsSync(databasePath)) {
    databasePath = await selectArkasDatabase(databasePath);
  }
  if (!databasePath) {
    return { canceled: true, transactions: [], returned: 0 };
  }
  return readAndRememberArkasDatabase(databasePath, filters);
});

ipcMain.handle("read-arkas-tax-recap", async (event, filters) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  let databasePath = settings?.path;
  if (!databasePath || !fs.existsSync(databasePath)) {
    databasePath = await selectArkasDatabase(databasePath);
  }
  if (!databasePath) return { canceled: true, taxes: [], returned: 0 };

  const result = await readArkasTaxRecap(databasePath, filters);
  saveArkasDatabasePath(databasePath);
  writeAppLog(
    "info",
    "frontend-main",
    `Rekap pajak ARKAS dibaca; ditemukan ${result.returned} transaksi pajak.`,
  );
  return {
    canceled: false,
    sourceName: path.basename(databasePath),
    ...result,
  };
});

ipcMain.handle("read-arkas-activities", async (event, filters) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  let databasePath = settings?.path;
  if (!databasePath || !fs.existsSync(databasePath)) {
    databasePath = await selectArkasDatabase(databasePath);
  }
  if (!databasePath) return { canceled: true, activities: [], returned: 0 };

  const result = await readArkasActivities(
    databasePath,
    filters || new Date().getFullYear(),
  );
  saveArkasDatabasePath(databasePath);
  writeAppLog(
    "info",
    "frontend-main",
    `Referensi kegiatan ARKAS tahun ${result.fiscalYear} dibaca; ditemukan ${result.returned} kegiatan.`,
  );
  return {
    canceled: false,
    sourceName: path.basename(databasePath),
    ...result,
  };
});

ipcMain.handle("read-arkas-activity-contexts", async (event) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  let databasePath = settings?.path;
  if (!databasePath || !fs.existsSync(databasePath)) {
    databasePath = await selectArkasDatabase(databasePath);
  }
  if (!databasePath) return { canceled: true, contexts: [] };

  const result = await readArkasActivityContexts(databasePath);
  saveArkasDatabasePath(databasePath);
  writeAppLog(
    "info",
    "frontend-main",
    `Konteks referensi kegiatan ARKAS dibaca; ditemukan ${result.contexts.length} konteks, termasuk draft.`,
  );
  return {
    canceled: false,
    sourceName: path.basename(databasePath),
    ...result,
  };
});

ipcMain.handle("read-arkas-reference-barang", async (event, filters) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  let databasePath = settings?.path;
  if (!databasePath || !fs.existsSync(databasePath)) {
    databasePath = await selectArkasDatabase(databasePath);
  }
  if (!databasePath) return { canceled: true, items: [], returned: 0 };

  const result = await readArkasReferenceBarang(databasePath, filters);
  saveArkasDatabasePath(databasePath);
  writeAppLog(
    "info",
    "frontend-main",
    `Referensi barang ARKAS tahun ${result.filters.fiscalYear} dibaca; ditemukan ${result.returned} barang.`,
  );
  return {
    canceled: false,
    sourceName: path.basename(databasePath),
    ...result,
  };
});

ipcMain.handle("read-arkas-contexts", async (event, options) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  let databasePath = settings?.path;
  if (!databasePath || !fs.existsSync(databasePath)) {
    databasePath = await selectArkasDatabase(databasePath);
  }
  if (!databasePath) return { canceled: true, contexts: [] };
  const result = await readArkasContexts(
    databasePath,
    options && options.includeUnapproved === true,
    options && options.includeAllRevisions === true,
  );
  saveArkasDatabasePath(databasePath);
  return {
    canceled: false,
    sourceName: path.basename(databasePath),
    ...result,
  };
});

ipcMain.handle("read-arkas-budget", async (event, filters) => {
  assertTrustedRenderer(event);
  const settings = readArkasDatabaseSettings();
  let databasePath = settings?.path;
  if (!databasePath || !fs.existsSync(databasePath)) {
    databasePath = await selectArkasDatabase(databasePath);
  }
  if (!databasePath) return { canceled: true, items: [], returned: 0 };

  const result = await readArkasBudget(databasePath, filters);
  saveArkasDatabasePath(databasePath);
  writeAppLog(
    "info",
    "frontend-main",
    `RKAS ARKAS tahun ${result.filters.fiscalYear} dibaca; ditemukan ${result.returned} rincian periode.`,
  );
  return {
    canceled: false,
    sourceName: path.basename(databasePath),
    ...result,
  };
});

const aiImageSettingsPath = () =>
  path.join(app.getPath("userData"), "ai-image-settings.dat");
const AI_IMAGE_PROVIDERS = new Set([
  "pollinations",
  "huggingface",
  "gemini",
  "openai",
  "custom",
]);

function assertTrustedRenderer(event) {
  // Batasi IPC pengaturan ke jendela utama dari origin aplikasi yang diizinkan.
  const rendererUrl = event.senderFrame?.url || "";
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    (!rendererUrl.startsWith("file://") &&
      !rendererUrl.startsWith("http://localhost:5173/") &&
      !rendererUrl.startsWith("http://127.0.0.1:5173/"))
  ) {
    throw new Error("Permintaan IPC berasal dari renderer yang tidak dikenal.");
  }
}

function initializeBackendSecurity() {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Penyimpanan aman sistem operasi belum tersedia.");
  }

  const keyPath = path.join(app.getPath("userData"), "database-key.dat");
  if (fs.existsSync(keyPath)) {
    databaseEncryptionKey = safeStorage.decryptString(fs.readFileSync(keyPath));
    if (!/^[0-9a-f]{64}$/i.test(databaseEncryptionKey)) {
      databaseEncryptionKey = "";
      throw new Error("Kunci database terenkripsi tidak valid.");
    }
  } else {
    databaseEncryptionKey = randomBytes(32).toString("hex");
    const temporaryPath = `${keyPath}.${randomUUID()}.tmp`;
    fs.writeFileSync(
      temporaryPath,
      safeStorage.encryptString(databaseEncryptionKey),
      { mode: 0o600, flag: "wx" },
    );
    fs.renameSync(temporaryPath, keyPath);
  }

  backendApiToken = randomBytes(32).toString("hex");
}

function normalizeAiImageSettings(settings) {
  // Validasi provider dan batasi panjang input sebelum pengaturan disimpan.
  if (!settings || typeof settings !== "object") {
    throw new Error("Format pengaturan AI gambar tidak valid.");
  }
  const provider = String(settings.provider || "")
    .trim()
    .toLowerCase();
  if (!AI_IMAGE_PROVIDERS.has(provider)) {
    throw new Error("Provider AI gambar tidak dikenal.");
  }

  const apiKey = String(settings.api_key || "").trim();
  const model = String(settings.model || "")
    .trim()
    .slice(0, 160);
  const apiEndpoint = String(settings.api_endpoint || "")
    .trim()
    .slice(0, 1000);
  if (apiKey.length > 8192) {
    throw new Error("API key terlalu panjang.");
  }

  return {
    provider,
    api_key: apiKey,
    model,
    api_endpoint: apiEndpoint,
  };
}

function readAiImageSettings() {
  // Baca berkas terenkripsi, uraikan JSON, lalu validasi bentuk pengaturannya.
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Penyimpanan aman sistem operasi belum tersedia.");
  }
  const settingsPath = aiImageSettingsPath();
  if (!fs.existsSync(settingsPath)) return null;

  const encrypted = fs.readFileSync(settingsPath);
  const settings = JSON.parse(safeStorage.decryptString(encrypted));
  return normalizeAiImageSettings(settings);
}

ipcMain.handle("get-ai-image-settings", (event) => {
  assertTrustedRenderer(event);
  const settings = readAiImageSettings();
  if (!settings) return null;
  return {
    provider: settings.provider,
    model: settings.model,
    api_endpoint: settings.api_endpoint,
    has_api_key: Boolean(settings.api_key),
  };
});

ipcMain.handle("save-ai-image-settings", (event, input) => {
  assertTrustedRenderer(event);
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Penyimpanan aman sistem operasi belum tersedia.");
  }
  const settings = normalizeAiImageSettings(input);
  if (!settings.api_key) {
    const previousSettings = readAiImageSettings();
    if (previousSettings?.provider === settings.provider) {
      settings.api_key = previousSettings.api_key;
    }
  }
  fs.writeFileSync(
    aiImageSettingsPath(),
    safeStorage.encryptString(JSON.stringify(settings)),
    { mode: 0o600 },
  );
  return {
    provider: settings.provider,
    model: settings.model,
    api_endpoint: settings.api_endpoint,
    has_api_key: Boolean(settings.api_key),
  };
});

ipcMain.handle("clear-ai-image-settings", (event) => {
  assertTrustedRenderer(event);
  const settingsPath = aiImageSettingsPath();
  if (fs.existsSync(settingsPath)) {
    fs.unlinkSync(settingsPath);
  }
  return true;
});

ipcMain.handle("generate-ai-image", async (event, kwitansiId, input) => {
  assertTrustedRenderer(event);
  const settings = readAiImageSettings();
  if (!settings) {
    throw new Error("Pengaturan provider AI gambar belum disimpan.");
  }
  if (!Number.isInteger(kwitansiId) || kwitansiId < 1) {
    throw new Error("ID kwitansi tidak valid.");
  }
  if (!input || typeof input !== "object") {
    throw new Error("Data permintaan gambar AI tidak valid.");
  }

  const backendUrl = getBackendBaseUrl();
  if (!backendUrl) {
    throw new Error("Backend belum siap. Coba beberapa saat lagi.");
  }
  const response = await fetch(
    `${backendUrl}/api/kwitansi/${kwitansiId}/generate-ai-image`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${backendApiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...input,
        provider: settings.provider,
        model: settings.model,
        api_endpoint: settings.api_endpoint,
        api_key: settings.api_key,
      }),
    },
  );

  let body;
  try {
    body = await response.json();
  } catch {
    body = {
      detail: `Backend memberi respons tidak valid (HTTP ${response.status}).`,
    };
  }
  return { status: response.status, body };
});

ipcMain.handle("get-arial-pdf-fonts", () => {
  if (process.platform !== "win32") {
    throw new Error("Font Arial PDF saat ini hanya didukung pada Windows.");
  }

  const fontsDir = path.join(
    process.env.WINDIR || process.env.SystemRoot || "C:\\Windows",
    "Fonts",
  );
  const fontFiles = {
    regular: "arial.ttf",
    bold: "arialbd.ttf",
    italics: "ariali.ttf",
    bolditalics: "arialbi.ttf",
  };
  const fonts = {};
  for (const [style, filename] of Object.entries(fontFiles)) {
    const fontPath = path.join(fontsDir, filename);
    if (!fs.existsSync(fontPath)) {
      throw new Error(`Font Arial ${style} tidak ditemukan: ${fontPath}`);
    }
    fonts[style] = fs.readFileSync(fontPath).toString("base64");
  }
  return fonts;
});

// Lokasi app.log agar bisa ditampilkan/diakses dari UI bila perlu
ipcMain.handle("get-log-path", () => APP_LOG_PATH);

/* ================================================================ */

Menu.setApplicationMenu(null);

/* ===================== APP EVENTS ===================== */
app.whenReady().then(async () => {
  protocol.handle("spj-pdf", (request) => {
    const url = new URL(request.url);
    const id = url.pathname.slice(1).replace(/\.pdf$/, "");
    const preview = url.hostname === "preview" ? spjPreviewPdfs.get(id) : null;
    if (!preview) {
      return new Response("PDF preview tidak ditemukan.", { status: 404 });
    }
    return new Response(preview.bytes, {
      headers: {
        "Content-Length": String(preview.bytes.length),
        "Content-Type": "application/pdf",
        "Cache-Control": "no-store",
      },
    });
  });

  let startupWindow;
  try {
    startupWindow = await createWindow();
  } catch (e) {
    writeAppLog(
      "error",
      "frontend-main",
      `Gagal memuat layar startup: ${e.message || e}`,
    );
    dialog.showErrorBox(
      "Aplikasi SPJ BOSP gagal dimulai",
      `Layar startup tidak dapat dimuat.\n\nPeriksa instalasi aplikasi dan log: ${APP_LOG_PATH}`,
    );
    app.quit();
    return;
  }

  try {
    setStartupStatus(
      "Menyiapkan keamanan data",
      "Memuat pengaturan keamanan untuk database.",
      10,
    );
    initializeBackendSecurity();
    setStartupStatus(
      "Menyiapkan database",
      "Memeriksa database dan menjalankan layanan aplikasi. Pembukaan pertama bisa memerlukan waktu lebih lama.",
      30,
    );
    await startPythonBackend();
  } catch (e) {
    backendStartupError = e;
    writeAppLog(
      "error",
      "frontend-main",
      `Gagal memulai backend child_process: ${e.message || e}`,
    );
  }
  if (!isQuitting && startupWindow) {
    await loadMainRenderer(startupWindow);
  }
});

app.on("before-quit", (event) => {
  isQuitting = true;
  writeAppLog("info", "frontend-main", "Aplikasi ditutup (before-quit)");
  if (backendShutdownComplete || backendShutdownInProgress) return;
  backendShutdownInProgress = true;
  event.preventDefault();
  stopBackend().finally(() => {
    backendShutdownComplete = true;
    app.quit();
  });
});

app.on("will-quit", () => {
  spjPreviewPdfs.clear();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
/* ===================================================== */
