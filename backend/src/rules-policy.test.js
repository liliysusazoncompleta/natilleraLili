import test from "node:test";
import assert from "node:assert/strict";
import {
  canPublishRules, modificationWindow, normalizePdfFileName, rulesStatus,
  validateConsultationContact, validatePdfBuffer, validateRulesMetadata
} from "./rules-policy.js";

test("the modification period includes the start date and expires after 30 calendar days", () => {
  const start = "2026-01-15T00:00:00.000Z";
  assert.equal(modificationWindow(start, new Date("2026-01-15T23:59:00Z")).canModify, true);
  assert.equal(modificationWindow(start, new Date("2026-02-13T23:59:00Z")).canModify, true);
  assert.deepEqual(modificationWindow(start, new Date("2026-02-14T00:00:00Z")), {
    canModify: false, deadline: new Date("2026-02-13T00:00:00.000Z"), daysRemaining: 0
  });
});

test("rules state reflects draft, publication, active window, definitive and historical periods", () => {
  const rules = { publishedAt: null, startDate: "2026-01-15", year: 2026 };
  assert.equal(rulesStatus(rules, new Date("2026-01-01")), "BORRADOR");
  assert.equal(rulesStatus({ ...rules, publishedAt: new Date("2026-01-01") }, new Date("2026-01-10")), "PUBLICADA");
  assert.equal(rulesStatus({ ...rules, publishedAt: new Date("2026-01-01") }, new Date("2026-01-20")), "VIGENTE");
  assert.equal(rulesStatus({ ...rules, publishedAt: new Date("2026-01-01") }, new Date("2026-02-14")), "DEFINITIVA");
  assert.equal(rulesStatus({ ...rules, publishedAt: new Date("2026-01-01"), year: 2025 }, new Date("2026-01-20")), "HISTORICA");
});

test("a draft remains publishable after its modification window expires when requirements are met", () => {
  const startDate = "2026-01-15T00:00:00.000Z";
  const now = new Date("2026-03-01T00:00:00.000Z");
  assert.equal(modificationWindow(startDate, now).canModify, false);
  assert.equal(canPublishRules({ hasPdf: true, activeContactCount: 1 }), true);
  assert.equal(canPublishRules({ hasPdf: false, activeContactCount: 1 }), false);
  assert.equal(canPublishRules({ hasPdf: true, activeContactCount: 0 }), false);
});

test("rules metadata and administrator consultation contacts are validated", () => {
  assert.deepEqual(validateRulesMetadata({ title: " Reglamento 2026 ", description: " Reglas " }), {
    title: "Reglamento 2026", description: "Reglas"
  });
  assert.throws(() => validateRulesMetadata({ title: " ", description: "" }), /El título es obligatorio/);
  assert.equal(validateConsultationContact({
    contactType: "PRINCIPAL", jobTitle: "Coordinadora", phone: "3001234567",
    city: "Medellín", department: "Antioquia", hours: "L-V 9 a 5"
  }).contactType, "PRINCIPAL");
  assert.throws(() => validateConsultationContact({ contactType: "OTRO" }), /tipo de contacto/);
});

test("PDF upload validates file signature, size, EOF and filename extension", () => {
  assert.equal(validatePdfBuffer(Buffer.from("%PDF-1.7\n%%EOF")).length, 14);
  assert.throws(() => validatePdfBuffer(Buffer.from("<html>%%EOF")), /firma PDF/);
  assert.throws(() => validatePdfBuffer(Buffer.from("%PDF-1.7")), /incompleto/);
  const maximumSizePdf = Buffer.alloc(15 * 1024 * 1024, 0x20);
  maximumSizePdf.write("%PDF-1.7\n");
  maximumSizePdf.write("%%EOF", maximumSizePdf.length - 5);
  assert.equal(validatePdfBuffer(maximumSizePdf).length, 15 * 1024 * 1024);
  assert.throws(() => validatePdfBuffer(Buffer.concat([maximumSizePdf, Buffer.from(" ")])), /15 MB/);
  assert.equal(normalizePdfFileName("Reglas 2026.pdf"), "Reglas 2026.pdf");
  assert.throws(() => normalizePdfFileName("../rules.txt"), /terminar en .pdf/);
});
