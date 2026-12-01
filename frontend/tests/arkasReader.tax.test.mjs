import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { getTandaTerimaTaxField } from "../src/spjConfig.js";

const require = createRequire(import.meta.url);
const {
  buildTaxRecapQuery,
  mapTaxRecapRow,
  normalizeFilters,
} = require("../arkasReader.cjs");

const taxSchema = {
  kas_umum: [
    "id_kas_umum",
    "id_kas_nota",
    "parent_id_kas_umum",
    "id_ref_bku",
    "id_anggaran",
    "tanggal_transaksi",
    "no_bukti",
    "uraian",
    "uraian_pajak",
    "saldo",
    "is_sspd",
    "soft_delete",
    "status_bku",
    "last_update",
  ],
  kas_umum_nota_pajak: ["id_kas_nota", "ntpn", "soft_delete", "last_update"],
  kas_umum_nota: ["id_kas_nota", "is_beli_di_siplah", "soft_delete"],
  anggaran: [
    "id_anggaran",
    "tahun_anggaran",
    "id_ref_sumber_dana",
    "soft_delete",
    "is_approve",
    "is_revisi",
    "is_aktif",
  ],
  ref_sumber_dana: ["id_ref_sumber_dana", "nama_sumber_dana"],
};

function createTaxSchemaDb() {
  const queries = [];
  return {
    queries,
    query(sql, parameters = []) {
      if (sql.includes("sqlite_master")) {
        const tableName = parameters[0].toLowerCase();
        return taxSchema[tableName] ? [{ name: tableName }] : [];
      }
      if (sql.startsWith("PRAGMA table_info")) {
        const tableName = sql.match(/"([^"]+)"/)[1].toLowerCase();
        return (taxSchema[tableName] || []).map((name) => ({ name }));
      }
      queries.push({ sql, parameters });
      return [];
    },
  };
}

test("selects NTPN from the ARKAS tax-note join", () => {
  const db = createTaxSchemaDb();
  buildTaxRecapQuery(db, { fiscalYear: 2026 });

  const query = db.queries[0].sql;
  assert.match(query, /ntpn_row\."ntpn" AS "ntpn"/);
  assert.doesNotMatch(query, /setoran\."ntpn"/);
  assert.match(query, /ntpn_row\."id_kas_nota" = parent\."id_kas_nota"/);
});

test("maps ARKAS tax rows to tax recap fields and extracts stated rates", () => {
  const row = mapTaxRecapRow({
    idKasUmum: 101,
    sourceUpdatedAt: "2026-03-12 10:30:00",
    tanggalTransaksi: "2026-03-12",
    uraianPajak: "Terima PPh 23 2%",
    parentUraian: "Belanja jasa pemeliharaan",
    parentNoBukti: "BPU-026",
    noBukti: "BPU-026",
    nominalPajak: 20000,
    parentNominal: 1000000,
    ntpn: "NTPN-123",
    nominalWajibDisetor: 15000,
    fiscalYear: 2026,
    sourceFundId: "1",
    sourceFundName: "BOSP Reguler",
    budgetId: "budget-1",
  });

  assert.deepEqual(
    {
      arkas_id: row.arkas_id,
      source_updated_at: row.source_updated_at,
      tanggal: row.tanggal,
      uraian: row.uraian,
      no_bukti: row.no_bukti,
      jenis_pajak: row.jenis_pajak,
      persentase_pajak: row.persentase_pajak,
      nominal_pajak: row.nominal_pajak,
      nominal_wajib_disetor: row.nominal_wajib_disetor,
      ntpn: row.ntpn,
    },
    {
      arkas_id: "101",
      source_updated_at: "2026-03-12 10:30:00",
      tanggal: "12-03-2026",
      uraian: "Belanja jasa pemeliharaan",
      no_bukti: "BPU-026",
      jenis_pajak: "PPh 23",
      persentase_pajak: 2,
      nominal_pajak: 20000,
      nominal_wajib_disetor: 0,
      ntpn: "NTPN-123",
    },
  );
});

test("keeps payable tax when NTPN is empty", () => {
  const row = mapTaxRecapRow({
    uraianPajak: "Terima PPh 23",
    nominalPajak: 20000,
    nominalWajibDisetor: 15000,
    ntpn: "",
  });

  assert.equal(row.nominal_wajib_disetor, 15000);
});

test("normalizes the fiscal scope filter shape used by the recap UI", () => {
  assert.deepEqual(
    normalizeFilters({
      fiscal_year: "2026",
      source_fund_id: "1",
      budget_id: "budget-1",
    }),
    {
      fiscalYear: 2026,
      sourceFundId: "1",
      budgetId: "budget-1",
    },
  );
});

test("infers the effective rate for ARKAS tax labels without a rate", () => {
  const row = mapTaxRecapRow({
    uraianPajak: "Terima PPh 21",
    nominalPajak: 50000,
    parentNominal: 1000000,
    isPph21: 1,
  });

  assert.equal(row.jenis_pajak, "PPh 21");
  assert.equal(row.persentase_pajak, 5);
});

test("selects the tax field present in the synced receipt data", () => {
  assert.equal(
    getTandaTerimaTaxField({
      penerima_list: [{ pph21: 0, pph23: 3000 }],
    }, "umum"),
    "pph23",
  );
  assert.equal(
    getTandaTerimaTaxField({
      penerima_list: [{ pph21: 25000, pph23: 0 }],
    }, "sewa"),
    "pph21",
  );
  assert.equal(
    getTandaTerimaTaxField({
      penerima_list: [{ pph21: 25000, pph23: 3000 }],
    }, "sewa"),
    "pph23",
  );
});
