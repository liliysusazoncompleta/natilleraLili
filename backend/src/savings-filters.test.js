import test from "node:test";
import assert from "node:assert/strict";
import { buildSavingsVigenciaWhere, buildSavingsWhere } from "./savings-filters.js";

test("socio savings queries always scope records and selected vigencia to the authenticated member", () => {
  assert.deepEqual(buildSavingsWhere("SOCIO", "member-7", {
    memberId: "member-from-query",
    vigenciaId: "vigencia-2026"
  }), {
    deletedAt: null,
    memberId: "member-7",
    vigenciaId: "vigencia-2026"
  });
});

test("administrator savings queries retain the selected member and vigencia filters", () => {
  assert.deepEqual(buildSavingsWhere("ADMINISTRADOR", null, {
    memberId: "member-7",
    vigenciaId: "vigencia-2026"
  }), {
    deletedAt: null,
    memberId: "member-7",
    vigenciaId: "vigencia-2026"
  });
});

test("socio vigencia options include their current period and periods with their own savings only", () => {
  assert.deepEqual(buildSavingsVigenciaWhere("SOCIO", "member-7", "vigencia-2026"), {
    deletedAt: null,
    OR: [
      { id: "vigencia-2026" },
      { savings: { some: { memberId: "member-7", deletedAt: null } } }
    ]
  });
  assert.deepEqual(buildSavingsVigenciaWhere("ADMINISTRADOR"), { deletedAt: null });
});
