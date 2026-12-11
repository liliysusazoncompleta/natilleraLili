import assert from "node:assert/strict";
import test from "node:test";
import {
  adminOnlyFieldNames, defaultFieldVisibility, filterActivityFinancialSummary, filterVisibleFields, roleFieldCatalog, visibleReportColumns
} from "./field-permissions.js";

test("activity financial summary respects permissions for every component of derived gains", () => {
  const summary = { directIncome: 840000, directCosts: 700000, activityGain: 140000, salesIncome: 825000, salesCosts: 0, salesGain: 825000, totalIncome: 1665000, totalCosts: 700000, gain: 965000 };
  assert.deepEqual(filterActivityFinancialSummary("ADMINISTRADOR", summary), summary);
  assert.deepEqual(filterActivityFinancialSummary("ADMINISTRADOR", summary, { sales: false }), {
    directIncome: 840000, directCosts: 700000, activityGain: 140000
  });
  assert.deepEqual(filterActivityFinancialSummary("ADMINISTRADOR", summary, { costs: false }), {
    directIncome: 840000, salesIncome: 825000, salesCosts: 0, salesGain: 825000, totalIncome: 1665000
  });
  assert.deepEqual(filterActivityFinancialSummary("SOCIO", summary), {});
});

test("activity receivables do not expose hidden participant, sales or payment fields", () => {
  const summary = { participantsPending: 60, salesPending: 70, totalPending: 130 };
  assert.deepEqual(filterActivityFinancialSummary("ADMINISTRADOR", summary), summary);
  assert.deepEqual(filterActivityFinancialSummary("ADMINISTRADOR", summary, { sales: false }), { participantsPending: 60 });
  assert.deepEqual(filterActivityFinancialSummary("ADMINISTRADOR", summary, { payments: false }), {});
  assert.deepEqual(filterActivityFinancialSummary("SOCIO", summary), {});
});

test("catalogs functional fields without audit, security or technical attributes", () => {
  assert.ok(roleFieldCatalog.liquidaciones.includes("totalPendingPayable"));
  assert.ok(roleFieldCatalog.dashboard.includes("gananciasActividades"));
  assert.ok(roleFieldCatalog.reportes.includes("finalAmount"));
  assert.ok(roleFieldCatalog.ahorros.includes("vigenciaYear"));
  for (const fields of Object.values(roleFieldCatalog)) {
    for (const field of fields) {
      assert.doesNotMatch(field, /password|token|createdAt|updatedAt|deletedAt|deletedBy|ipAddress|audit|secret|^id$/i);
    }
  }
  assert.equal(roleFieldCatalog.socios.includes("createdAt"), false);
  assert.equal(roleFieldCatalog.usuarios.includes("lastLoginAt"), false);
});

test("preserves raffle projection fields used by the monthly draws screen", () => {
  const projection = {
    collectedAmount: "100.00",
    adminCommission: "3.00",
    winnerAmount: "97.00",
    noWinnerAmount: "97.00",
    eligibleCount: 2,
    noWinnerShares: [{ memberId: "member-1", type: "SOCIO", amount: "48.50" }]
  };
  const response = filterVisibleFields("ADMINISTRADOR", "rifas", { projection });
  const filteredProjection = filterVisibleFields("ADMINISTRADOR", "rifas", response.projection);

  assert.deepEqual(filteredProjection, projection);
});

test("applies explicit visibility settings and excludes unknown technical fields", () => {
  const filtered = filterVisibleFields("SOCIO", "ahorros", {
    id: "saving-1", date: new Date("2026-01-01"), amount: 100, observation: "aporte",
    createdAt: new Date(), deletedAt: null, internalSecret: "secret"
  }, { amount: false, observation: true });
  assert.deepEqual(Object.keys(filtered), ["id", "date", "observation"]);
  assert.equal(defaultFieldVisibility("SOCIO", "ahorros", "amount"), true);
});

test("never exposes administrative earnings to non-administrator roles", () => {
  for (const role of ["SOCIO", "AUXILIAR", "CONSULTA", "INVITADO"]) {
    for (const field of adminOnlyFieldNames) {
      const result = filterVisibleFields(role, "liquidaciones", { id: "l", savings: 50, [field]: 25 }, { [field]: true });
      assert.equal(Object.hasOwn(result, field), false);
    }
  }
  assert.equal(defaultFieldVisibility("SOCIO", "socios", "phone"), false);
  assert.equal(defaultFieldVisibility("ADMINISTRADOR", "socios", "phone"), true);
});

test("keeps distribution audit metadata restricted to administrators", () => {
  const record = {
    id: "l", finalAmount: "100.00", distributionConfigSnapshot: { version: 1 },
    distributionDetails: { method: "HYBRID" }, calculatedAt: new Date(), calculatedById: "user-1"
  };
  const memberView = filterVisibleFields("SOCIO", "liquidaciones", record);
  assert.deepEqual(memberView, { id: "l", finalAmount: "100.00" });
  const adminView = filterVisibleFields("ADMINISTRADOR", "liquidaciones", record);
  assert.equal(adminView.distributionConfigSnapshot.version, 1);
});

test("omits administrative commission columns from non-admin report exports", () => {
  const columns = ["Socio", "Ahorros", "Comisión administrativa", "Valor final"];
  const fields = ["member", "savings", "adminCommission", "finalAmount"];
  assert.deepEqual(visibleReportColumns("SOCIO", columns, fields).map(({ index }) => index), [0, 1, 3]);
  assert.equal(visibleReportColumns("ADMINISTRADOR", columns, fields).length, 4);
});
