import test from "node:test";
import assert from "node:assert/strict";
import { renderAsyncStateMarkup } from "../src/asyncState.mjs";

test("renders indeterminate loading with an accessible status and no fake percent", () => {
  const markup = renderAsyncStateMarkup({
    title: "Memuat RKAS",
    detail: "Menyiapkan data.",
  });

  assert.match(markup, /role="status"/);
  assert.match(markup, /aria-busy="true"/);
  assert.match(markup, /sync-progress-ring" aria-hidden="true"/);
  assert.doesNotMatch(markup, /role="progressbar"|>0%<\/span>/);
});

test("escapes titles and details", () => {
  const markup = renderAsyncStateMarkup({
    title: "<Sinkron>",
    detail: "RKAS & barang",
  });

  assert.match(markup, /&lt;Sinkron&gt;/);
  assert.match(markup, /RKAS &amp; barang/);
});

test("renders terminal states without a loading spinner", () => {
  const markup = renderAsyncStateMarkup({
    state: "error",
    title: "Sinkronisasi gagal",
    detail: "Coba lagi.",
  });

  assert.match(markup, /sync-progress--error/);
  assert.match(markup, /role="alert"/);
  assert.doesNotMatch(markup, /aria-busy|is-loading/);
});
