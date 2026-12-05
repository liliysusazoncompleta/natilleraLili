import test from "node:test";
import assert from "node:assert/strict";
import {
  activitySaleObservations,
  activitySalePaymentStatus,
  normalizeActivitySales,
  summarizeActivitySales
} from "./activity-sales-finance.mjs";

test("normaliza una respuesta vacía o incompleta sin provocar pantallas en blanco", () => {
  assert.deepEqual(normalizeActivitySales(null), []);
  assert.deepEqual(normalizeActivitySales([{ id: "s1" }]), [{ id: "s1", payments: [] }]);
});

test("resume únicamente las compras recibidas y sus saldos", () => {
  const sales = normalizeActivitySales([
    { amountDue: 100, balance: 40 },
    { amountDue: 50, balance: 0 }
  ]);
  assert.deepEqual(summarizeActivitySales(sales), {
    totalPurchases: 150,
    totalPending: 40,
    purchaseCount: 2
  });
});

test("identifica el estado de pago y consolida observaciones de abonos", () => {
  assert.equal(activitySalePaymentStatus({ balance: 0, amountPaid: 50 }), "Pagada");
  assert.equal(activitySalePaymentStatus({ balance: 20, amountPaid: 10 }), "Abonada");
  assert.equal(activitySalePaymentStatus({ balance: 20, amountPaid: 0 }), "Pendiente");
  assert.equal(activitySaleObservations({ payments: [
    { observations: "Pago parcial" },
    { observations: "Pago parcial" },
    { observations: null }
  ] }), "Pago parcial");
});
