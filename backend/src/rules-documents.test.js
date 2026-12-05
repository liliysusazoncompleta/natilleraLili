import test from "node:test";
import assert from "node:assert/strict";
import { createRulesPdf, createRulesWord } from "./rules-documents.js";

const rules = {
  title: "Reglamento de la Natillera",
  year: 2026,
  description: "Descripción con acentos: Medellín, Antioquia.",
  content: "Primera regla\n\nSegunda regla con ñ y tildes.",
  publishedAt: new Date("2026-03-10T12:00:00.000Z")
};

test("generates a readable PDF from rules content", async () => {
  const pdf = await createRulesPdf(rules);
  assert.ok(pdf.length > 500);
  assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(pdf.includes(Buffer.from("%%EOF")));
});

test("generates a DOCX package from rules content", async () => {
  const word = await createRulesWord(rules);
  assert.ok(word.length > 500);
  assert.equal(word.subarray(0, 2).toString("ascii"), "PK");
});

test("generates PDF and DOCX when the official rules are stored in description", async () => {
  const descriptionOnlyRules = { ...rules, description: rules.content, content: "" };
  const [pdf, word] = await Promise.all([
    createRulesPdf(descriptionOnlyRules),
    createRulesWord(descriptionOnlyRules)
  ]);
  assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(pdf.includes(Buffer.from("%%EOF")));
  assert.equal(word.subarray(0, 2).toString("ascii"), "PK");
});
