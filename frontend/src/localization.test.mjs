import test from "node:test";
import assert from "node:assert/strict";
import { dateInputValue, displayValue, formatDateValue, isInternalIdentifierField, labelForField, todayDateInputValue } from "./localization.js";

test("internal identifier fields are hidden from generic table columns", () => {
  for (const field of ["id", "entityId", "entity_id", "code", "codigo", "CODIGO"]) {
    assert.equal(isInternalIdentifierField(field), true, `${field} should be hidden`);
    assert.equal(labelForField(field), "");
  }

  for (const field of ["memberId", "raffleNumber", "document"]) {
    assert.equal(isInternalIdentifierField(field), false, `${field} is a meaningful business field`);
  }
});

test("calendar date fields display the selected day without timezone shifts", () => {
  const date = "2026-02-15T00:00:00.000Z";
  const expected = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeZone: "UTC" })
    .format(new Date(date));
  assert.equal(displayValue("date", date), expected);
  assert.equal(displayValue("joinedAt", date), expected);
  assert.equal(displayValue("startDate", date), expected);
  assert.equal(displayValue("lastPaymentDate", date), expected);
  assert.equal(formatDateValue(date, { dateOnly: true }), expected);
});

test("savings display the vigencia year instead of the internal vigencia ID", () => {
  assert.equal(displayValue("vigenciaYear", 2026), "2026");
});

test("date input conversion preserves the entered calendar day", () => {
  assert.equal(dateInputValue("2026-02-15T00:00:00.000Z"), "2026-02-15");
  assert.equal(dateInputValue("not a date"), "");
  assert.match(todayDateInputValue(), /^\d{4}-\d{2}-\d{2}$/);
});

test("date input conversion supports the local calendar day for payment timestamps", () => {
  assert.equal(dateInputValue("2026-11-29T04:30:00.000Z", "America/Bogota"), "2026-11-28");
  assert.equal(dateInputValue("2026-11-29T05:30:00.000Z", "America/Bogota"), "2026-11-29");
});
