function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

export function renderAsyncStateMarkup({
  state = "loading",
  title,
  detail = "",
}) {
  const validState = ["success", "error", "warning", "cancelled"].includes(
    state,
  )
    ? state
    : "loading";
  const isLoading = validState === "loading";
  const role = validState === "error" ? "alert" : "status";
  const live = validState === "error" ? "assertive" : "polite";
  const icon = {
    success: "✓",
    error: "!",
    warning: "!",
    cancelled: "–",
  }[validState];
  const indicator = isLoading
    ? '<div class="sync-progress-ring" aria-hidden="true"></div>'
    : `<span class="sync-progress-status-icon" aria-hidden="true">${icon}</span>`;

  return `
    <div class="sync-progress sync-progress--${validState}" role="${role}" aria-live="${live}"${isLoading ? ' aria-busy="true"' : ""}>
      ${indicator}
      <div class="sync-progress-copy">
        <strong>${escapeHtml(title)}</strong>
        ${detail ? `<small>${escapeHtml(detail)}</small>` : ""}
      </div>
    </div>`;
}
