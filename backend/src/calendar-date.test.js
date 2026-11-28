import test from "node:test";
import assert from "node:assert/strict";
import { parseCalendarDate } from "./calendar-date.js";

test("calendar dates retain the selected day at UTC midnight", () => {
  assert.equal(parseCalendarDate("2026-02-15").toISOString(), "2026-02-15T00:00:00.000Z");
});

test("calendar dates reject malformed and impossible dates", () => {
  assert.throws(() => parseCalendarDate("2026-02-30"), /no es válida/);
  assert.throws(() => parseCalendarDate("2026-2-15"), /YYYY-MM-DD/);
  assert.throws(() => parseCalendarDate("2026-02-15T00:00:00Z"), /YYYY-MM-DD/);
});
