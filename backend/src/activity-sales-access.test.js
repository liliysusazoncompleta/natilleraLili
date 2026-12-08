import test from "node:test";
import assert from "node:assert/strict";
import { activitySalesScope, canManageActivitySales } from "./activity-sales-access.js";

test("socio queda restringido a sus ventas y actividades", () => {
  const scope = activitySalesScope("SOCIO", "member-1", "activity-1");
  assert.deepEqual(scope.activityWhere, {
    id: "activity-1",
    deletedAt: null,
    OR: [
      { participants: { some: { memberId: "member-1" } } },
      { sales: { some: { memberId: "member-1" } } }
    ]
  });
  assert.deepEqual(scope.salesWhere, { activityId: "activity-1", memberId: "member-1" });
});

test("administrador conserva la consulta global de ventas de la actividad", () => {
  const scope = activitySalesScope("ADMINISTRADOR", null, "activity-1");
  assert.deepEqual(scope.activityWhere, { id: "activity-1", deletedAt: null });
  assert.deepEqual(scope.salesWhere, { activityId: "activity-1" });
});

test("solo el administrador puede gestionar ventas en una vigencia abierta", () => {
  assert.equal(canManageActivitySales("ADMINISTRADOR", "ABIERTA"), true);
  assert.equal(canManageActivitySales("ADMINISTRADOR", "CERRADA"), false);
  assert.equal(canManageActivitySales("ADMINISTRADOR", undefined), false);
  assert.equal(canManageActivitySales("SOCIO", "ABIERTA"), false);
});
