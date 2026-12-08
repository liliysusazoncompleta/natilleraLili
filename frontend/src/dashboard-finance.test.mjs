import test from "node:test";
import assert from "node:assert/strict";
import { dashboardWithOfficialDebtTotals } from "./dashboard-finance.mjs";

test("dashboard debt and loan indicators mirror the official debts and portfolio endpoints", () => {
  const dashboard = dashboardWithOfficialDebtTotals(
    {
      totalAhorrado: 500_000, totalPrestado: null, carteraPendiente: null,
      capitalRecuperado: null, interesesGenerados: null, interesesRecaudados: null,
      interesesPendientes: null, prestamosActivos: null, prestamosFinalizados: null,
      prestamosCancelados: null, prestamosConDeuda: null, totalCarteraPrestamos: null,
      totalRecaudadoPrestamos: null, deudasPendientes: null, deudasPorConcepto: null,
      sociosConDeudaVigente: null
    },
    {
      items: [
        { memberId: "member-1", totals: { total: 152_000 } },
        { memberId: "member-2", totals: { total: 50_000 } },
        { memberId: null, totals: { total: 25_000 } }
      ],
      totals: { activities: 150_000, sales: 2_000, raffles: 0, loans: 50_000, total: 202_000 }
    },
    {
      capitalPrestadoTotal: 1_000_000,
      capitalPendiente: 600_000,
      capitalRecuperado: 400_000,
      interesesGenerados: 80_000,
      interesesRecaudados: 50_000,
      interesesPendientes: 30_000,
      prestamosCancelados: 1,
      prestamosActivos: 2,
      prestamosFinalizados: 1,
      prestamosConDeuda: 2,
      carteraTotal: 630_000,
      totalRecaudado: 450_000
    }
  );

  assert.equal(dashboard.totalAhorrado, 500_000);
  assert.equal(dashboard.deudasPendientes, 202_000);
  assert.deepEqual(dashboard.deudasPorConcepto, {
    activities: 150_000, sales: 2_000, raffles: 0, loans: 50_000, total: 202_000
  });
  assert.equal(dashboard.totalCarteraPrestamos, 630_000);
  assert.equal(dashboard.carteraPendiente, 600_000);
  assert.equal(dashboard.capitalRecuperado, 400_000);
  assert.equal(dashboard.totalRecaudadoPrestamos, 450_000);
  assert.equal(dashboard.interesesPendientes, 30_000);
  assert.equal(dashboard.prestamosCancelados, 1);
  assert.equal(dashboard.prestamosActivos, 2);
  assert.equal(dashboard.prestamosFinalizados, 1);
  assert.equal(dashboard.sociosConDeudaVigente, 2);
});

test("dashboard does not expose debt indicators hidden by dashboard field permissions", () => {
  const dashboard = dashboardWithOfficialDebtTotals(
    { totalAhorrado: 500_000 },
    { items: [], totals: { activities: 0, sales: 0, raffles: 0, loans: 0, total: 0 } },
    { capitalPrestadoTotal: 0, capitalPendiente: 0, capitalRecuperado: 0 }
  );
  assert.deepEqual(dashboard, { totalAhorrado: 500_000 });
});

test("dashboard prefers the vigencia financial summary shared with liquidation preview", () => {
  const dashboard = dashboardWithOfficialDebtTotals(
    {
      totalAhorrado: 1,
      gananciasActividades: 2,
      financialSummary: {
        totalAhorrado: "100.00",
        gananciasActividades: "60.00",
        gananciasPrestamos: "20.00",
        gananciasRifas: "10.00",
        deudasPendientes: "30.00",
        deudasPorConcepto: { activities: "5.00", sales: "4.00", raffles: "1.00", loans: "20.00", other: "0.00", total: "30.00" },
        interesesRecaudados: "20.00",
        totalPrestado: "50.00",
        capitalRecuperado: "10.00",
        carteraPendiente: "40.00",
        interesesGenerados: "25.00",
        interesesPendientes: "5.00",
        prestamosActivos: 1,
        prestamosFinalizados: 0,
        prestamosCancelados: 0,
        prestamosConDeuda: 1,
        totalCarteraPrestamos: "45.00",
        totalRecaudadoPrestamos: "20.00",
        sociosConDeudaVigente: 1,
        valorTotalEntregar: "80.00"
      }
    },
    { items: [], totals: { activities: 999, sales: 0, raffles: 0, loans: 0, total: 999 } },
    { capitalPrestadoTotal: 999, capitalPendiente: 999 }
  );

  assert.equal(dashboard.gananciasActividades, "60.00");
  assert.equal(dashboard.deudasPendientes, "30.00");
  assert.equal(dashboard.totalPrestado, "50.00");
  assert.equal(dashboard.valorTotalEntregar, "80.00");
});
