"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { readArkasSchema } = require("./arkasReader.cjs");

function formatSchema(schema) {
  return schema
    .map((object) => {
      const lines = [`${object.type.toUpperCase()}: ${object.name}`];
      if (object.tableName && object.tableName !== object.name) {
        lines.push(`  Tabel: ${object.tableName}`);
      }

      if (object.columns) {
        lines.push("  Kolom:");
        for (const column of object.columns) {
          const flags = [
            column.pk ? `PK ${column.pk}` : "",
            column.notnull ? "NOT NULL" : "",
            column.dflt_value !== null ? `DEFAULT ${column.dflt_value}` : "",
          ]
            .filter(Boolean)
            .join(", ");
          lines.push(
            `    ${column.name} ${column.type || "ANY"}${flags ? ` (${flags})` : ""}`,
          );
        }
      }

      if (object.foreignKeys?.length) {
        lines.push("  Foreign key:");
        for (const key of object.foreignKeys) {
          lines.push(
            `    ${key.from} -> ${key.table}.${key.to} (ON UPDATE ${key.on_update}, ON DELETE ${key.on_delete})`,
          );
        }
      }

      if (object.indexes?.length) {
        lines.push("  Index:");
        for (const index of object.indexes) {
          const columns = index.columns.map((column) => column.name).join(", ");
          lines.push(
            `    ${index.name}: ${columns}${index.unique ? " (UNIQUE)" : ""}`,
          );
        }
      }

      if (object.sql) {
        lines.push(`  SQL: ${object.sql}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

async function main() {
  const databasePath = process.argv[2];
  if (!databasePath) {
    throw new Error(
      'Gunakan: node frontend/lihat-struktur-arkas.cjs "C:\\path\\ke\\database.db" ["C:\\path\\hasil.txt"]',
    );
  }

  const resolvedDatabasePath = path.resolve(databasePath);
  const outputPath = process.argv[3]
    ? path.resolve(process.argv[3])
    : path.join(
        path.dirname(resolvedDatabasePath),
        `${path.parse(resolvedDatabasePath).name}-struktur.txt`,
      );
  if (path.extname(outputPath).toLowerCase() !== ".txt") {
    throw new Error("File keluaran harus menggunakan ekstensi .txt.");
  }
  if (outputPath.toLowerCase() === resolvedDatabasePath.toLowerCase()) {
    throw new Error("File keluaran tidak boleh sama dengan file database.");
  }

  const schema = await readArkasSchema(resolvedDatabasePath);
  const report =
    schema.length > 0
      ? formatSchema(schema)
      : "Tidak ada tabel atau objek skema yang ditemukan.";
  fs.writeFileSync(outputPath, `${report}\n`, "utf8");

  console.log(`Struktur ${schema.length} objek database disimpan ke: ${outputPath}`);
}

main().catch((error) => {
  console.error(`Gagal membaca struktur database ARKAS: ${error.message}`);
  process.exitCode = 1;
});
