const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  isDev: () => ipcRenderer.invoke("is-dev"),
  onStartupStatus: listener =>
    ipcRenderer.on("startup-status", (_event, status) => listener(status)),

  // BUGFIX: backend sekarang child_process dengan port dinamis — renderer
  // tidak boleh hardcode http://127.0.0.1:8000 lagi. Ambil base URL dari main process.
  getBackendUrl: () => ipcRenderer.invoke("get-backend-url"),
  getBackendToken: () => ipcRenderer.invoke("get-backend-token"),
  readArkasTransactions: filters =>
    ipcRenderer.invoke("read-arkas-transactions", filters),
  readArkasTaxRecap: filters =>
    ipcRenderer.invoke("read-arkas-tax-recap", filters),
  readArkasActivities: filters =>
    ipcRenderer.invoke("read-arkas-activities", filters),
  readArkasActivityContexts: () =>
    ipcRenderer.invoke("read-arkas-activity-contexts"),
  readArkasReferenceBarang: filters =>
    ipcRenderer.invoke("read-arkas-reference-barang", filters),
  readArkasBudget: filters =>
    ipcRenderer.invoke("read-arkas-budget", filters),
  readArkasContexts: () => ipcRenderer.invoke("read-arkas-contexts"),
  readArkasRkasContexts: () =>
    ipcRenderer.invoke("read-arkas-contexts", {
      includeUnapproved: true,
      includeAllRevisions: true,
    }),
  getArkasDatabaseInfo: () => ipcRenderer.invoke("get-arkas-database-info"),
  selectArkasDatabase: () => ipcRenderer.invoke("select-arkas-database"),
  getArialPdfFonts: () => ipcRenderer.invoke("get-arial-pdf-fonts"),
  getPrinters: () => ipcRenderer.invoke("get-printers"),
  createSpjPreviewPdf: pdfData =>
    ipcRenderer.invoke("create-spj-preview-pdf", pdfData),
  removeSpjPreviewPdf: id =>
    ipcRenderer.invoke("remove-spj-preview-pdf", id),
  printSpjHtml: (printHtml, printerName) =>
    ipcRenderer.invoke("print-spj-html", printHtml, printerName),
  getAiImageSettings: () => ipcRenderer.invoke("get-ai-image-settings"),
  saveAiImageSettings: settings =>
    ipcRenderer.invoke("save-ai-image-settings", settings),
  clearAiImageSettings: () => ipcRenderer.invoke("clear-ai-image-settings"),
  generateAiImage: (kwitansiId, input) =>
    ipcRenderer.invoke("generate-ai-image", kwitansiId, input),

  // WAJIB: semua kejadian frontend dicatat ke app.log (ditulis main process,
  // satu file yang sama dengan log backend child_process).
  logApp: (level, message) =>
    ipcRenderer.invoke("renderer-log", { level: String(level || "info"), message: String(message || "") }),
  getLogPath: () => ipcRenderer.invoke("get-log-path"),

  checkForUpdates: () => ipcRenderer.send("check-for-updates"),
  restartApp: () => ipcRenderer.send("restart-app"),
  restartApplication: () => ipcRenderer.send("restart-application"),

  onUpdateAvailable: listener =>
    ipcRenderer.on("update-available", (_, info) => listener(info)),

  onUpdateNotAvailable: listener =>
    ipcRenderer.on("update-not-available", (_, info) => listener(info)),

  onDownloadProgress: listener =>
    ipcRenderer.on("download-progress", (_, progress) => listener(progress)),

  onUpdateDownloaded: listener =>
    ipcRenderer.on("update-downloaded", (_, info) => listener(info)),

  onUpdateError: listener =>
    ipcRenderer.on("update-error", (_, error) => listener(error)),
});
