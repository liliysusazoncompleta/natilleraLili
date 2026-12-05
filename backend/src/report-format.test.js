import assert from "node:assert/strict";
import test from "node:test";
import XLSX from "xlsx-js-style";
import { createReportWorkbook, createReportWorksheet, formatCopAmount, formatGenerationTimestamp } from "./report-format.js";

test("formats Colombian pesos with grouping, no decimals, and no scientific notation", () => {
  assert.equal(formatCopAmount(1_000), "$ 1.000");
  assert.equal(formatCopAmount(25_500), "$ 25.500");
  assert.equal(formatCopAmount(1_250_000), "$ 1.250.000");
  assert.equal(formatCopAmount(10_000_000.4), "$ 10.000.000");
  assert.throws(() => formatCopAmount(Number.NaN), /número finito/);
});

test("formats generation time in Bogota local time", () => {
  assert.equal(formatGenerationTimestamp("2026-12-05T14:30:00.000Z"), "05/12/2026 09:30 AM");
});

test("builds Excel reports with bold headings, currency cells, and generation traceability", () => {
  const report = {
    title: "Ganancias por vigencia",
    columns: ["Concepto", "Valor"],
    rows: [["Ahorros", 21_305_000], ["Capital prestado", 4_500_000], ["Total", 25_805_000]],
    generatedAt: "05/12/2026 09:30 AM",
    generatedBy: "Katherine Mosquera Valencia"
  };
  const worksheet = createReportWorksheet(report);
  assert.equal(worksheet.A1.s.font.bold, true);
  assert.equal(worksheet.A4.s.font.bold, true);
  assert.equal(worksheet.A7.s.font.bold, true);

  const buffer = createReportWorkbook(report);
  const workbook = XLSX.read(buffer, { type: "buffer", cellStyles: true });
  const sheet = workbook.Sheets.Reporte;
  assert.equal(sheet.A1.v, "AHORRO NAVIDEÑO");
  assert.equal(sheet.B5.v, 21_305_000);
  assert.equal(sheet.B5.z, '"$" #,##0');
  assert.equal(sheet.A11.v, "Usuario que generó el reporte:");
  assert.equal(sheet.B11.v, "Katherine Mosquera Valencia");
});
