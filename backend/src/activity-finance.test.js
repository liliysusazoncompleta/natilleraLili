import test from "node:test";
import assert from "node:assert/strict";
import { allocateInitialSalePayment, assertActivityCanReopen, calculateActivityExpenseTotal, calculateActivityGains, calculateActivityParticipantGains, calculateActivityProfit, calculateParticipantBalance, calculateParticipantIncome, calculateSaleTotals, calculateActivityTotals, inspectActivityClosure, latestActivityClosureEvents, normalizeOptionalActivityCost, participantBalanceWithoutPayment, pendingSaleDebts, snapshotSaleProduct, summarizeActivityFinancials, summarizeActivityReceivables } from "./activity-finance.js";

test("activity reopen requires a closed activity and an open vigencia", () => {
  assert.doesNotThrow(() => assertActivityCanReopen("ABIERTA", { action: "ACTIVITY_CLOSED" }));
  assert.throws(() => assertActivityCanReopen("LIQUIDADA", { action: "ACTIVITY_CLOSED" }), { status: 409 });
  assert.throws(() => assertActivityCanReopen("CERRADA", { action: "ACTIVITY_CLOSED" }), { status: 409 });
  assert.throws(() => assertActivityCanReopen("ABIERTA", { action: "ACTIVITY_REOPENED" }), { status: 409 });
  assert.throws(() => assertActivityCanReopen("ABIERTA", null), { status: 409 });
});

test("activity closure status follows the latest close or reopen event", () => {
  const closedAt = new Date("2026-01-01T10:00:00Z");
  const reopenedAt = new Date("2026-01-02T10:00:00Z");
  const closedAgainAt = new Date("2026-01-03T10:00:00Z");
  const events = [
    { id: "close-2", entityId: "first", action: "ACTIVITY_CLOSED", createdAt: closedAgainAt },
    { id: "reopen-1", entityId: "first", action: "ACTIVITY_REOPENED", createdAt: reopenedAt },
    { id: "close-1", entityId: "first", action: "ACTIVITY_CLOSED", createdAt: closedAt },
    { id: "reopen-2", entityId: "second", action: "ACTIVITY_REOPENED", createdAt: reopenedAt },
    { id: "close-3", entityId: "second", action: "ACTIVITY_CLOSED", createdAt: closedAt }
  ];
  const latest = latestActivityClosureEvents(events);
  assert.equal(latest.get("first").action, "ACTIVITY_CLOSED");
  assert.equal(latest.get("first").createdAt, closedAgainAt);
  assert.equal(latest.get("second").action, "ACTIVITY_REOPENED");
});

test("participant income uses registered participant count and exact cents", () => {
  assert.equal(calculateParticipantIncome("150000.00", 12), 1800000);
  assert.equal(calculateParticipantIncome("0.15", 3), 0.45);
  assert.equal(calculateParticipantIncome("150000.00", 0), 0);
  assert.throws(() => calculateParticipantIncome("10.00", -1), RangeError);
  assert.throws(() => calculateParticipantIncome("10.00", 1.5), RangeError);
  assert.throws(() => calculateParticipantIncome("999999999999.99", 2), RangeError);
});

test("activity expenses sum to exact cents and reject invalid or overflowing amounts", () => {
  assert.equal(calculateActivityExpenseTotal([{ amount: "0.10" }, { amount: "0.20" }]), 0.3);
  assert.equal(calculateActivityExpenseTotal([]), 0);
  assert.throws(() => calculateActivityExpenseTotal([{ amount: "-0.01" }]), RangeError);
  assert.throws(() => calculateActivityExpenseTotal([{ amount: "999999999999.99" }, { amount: "0.01" }]), RangeError);
});

test("projected participant and sale income includes receivables only once", () => {
  const participants = [{ payments: [{ amount: "40.00" }] }, { payments: [{ amount: "100.00" }] }];
  const sales = [{ quantity: 2, unitCost: "10.00", unitPrice: "50.00", payments: [{ amount: "30.00" }] }];
  const activity = {
    participantCost: "100.00", participants, sales,
    income: calculateParticipantIncome("100.00", participants.length),
    costs: calculateActivityExpenseTotal([{ amount: "50.00" }, { amount: "25.00" }])
  };
  assert.equal(summarizeActivityReceivables(activity).totalPending, 130);
  assert.equal(summarizeActivityFinancials(activity, sales).gain, 205);
});

test("activity receivables include participant and sales balances without double counting payments", () => {
  const activity = {
    participantCost: "100.00",
    participants: [{ payments: [{ amount: "40.00" }] }, { payments: [{ amount: "100.00" }] }],
    sales: [{ quantity: 2, unitCost: "10.00", unitPrice: "50.00", payments: [{ amount: "30.00" }] }]
  };
  assert.deepEqual(summarizeActivityReceivables(activity), {
    participantsPending: 60, salesPending: 70, totalPending: 130
  });
  assert.deepEqual(summarizeActivityReceivables({ participantCost: "0.00", participants: [], sales: [] }), {
    participantsPending: 0, salesPending: 0, totalPending: 0
  });
});

test("activity gains are split equally among participants regardless of savings", () => {
  const gains = calculateActivityGains({
    income: 100,
    costs: 10,
    participants: [
      { id: "member-1", savings: 300 },
      { id: "member-2", savings: 100 }
    ]
  });

  assert.deepEqual(gains, [
    { memberId: "member-1", gain: 45 },
    { memberId: "member-2", gain: 45 }
  ]);
});

test("activity gains are split equally when participants have no savings", () => {
  const gains = calculateActivityGains({
    income: 10,
    costs: 0,
    participants: [{ id: "member-1", savings: 0 }, { id: "member-2", savings: 0 }, { id: "member-3", savings: 0 }]
  });

  assert.deepEqual(gains, [
    { memberId: "member-1", gain: 3.33 },
    { memberId: "member-2", gain: 3.33 },
    { memberId: "member-3", gain: 3.34 }
  ]);
});

test("activity gain allocation never creates a negative share when profit is only one cent", () => {
  const gains = calculateActivityGains({
    income: 0.01,
    costs: 0,
    participants: [{ id: "member-1", savings: 0 }, { id: "member-2", savings: 0 }, { id: "member-3", savings: 0 }]
  });

  assert.deepEqual(gains.map(({ gain }) => gain), [0, 0, 0.01]);
});

test("participant payment balance supports partial installments and cannot become negative", () => {
  assert.deepEqual(calculateParticipantBalance(50, [10, 15]), {
    amountDue: 50,
    amountPaid: 25,
    balance: 25
  });
  assert.deepEqual(calculateParticipantBalance(50, [25, 30]), {
    amountDue: 50,
    amountPaid: 55,
    balance: 0
  });
});

test("editing a payment validates the available balance without counting the old payment", () => {
  const payments = [{ id: "first", amount: "30.00" }, { id: "second", amount: "20.00" }];
  assert.deepEqual(participantBalanceWithoutPayment(100, payments, "first"), {
    amountDue: 100,
    amountPaid: 20,
    balance: 80
  });
  assert.deepEqual(participantBalanceWithoutPayment(100, payments, "second"), {
    amountDue: 100,
    amountPaid: 30,
    balance: 70
  });
});

test("sales add product revenue and cost without charging other participants", () => {
  const sales = [
    { quantity: 3, unitCost: "0.10", unitPrice: "0.25" },
    { quantity: 2, unitCost: "1.20", unitPrice: "2.50" }
  ];
  assert.deepEqual(calculateSaleTotals(sales[0]), { cost: 0.3, price: 0.75 });
  const totals = calculateActivityTotals({ income: "10.00", costs: "2.00" }, sales);
  assert.deepEqual(totals, { income: 15.75, costs: 4.7 });
  assert.deepEqual(calculateActivityGains({ ...totals, participants: [{ id: "p", savings: 0 }] }), [{ memberId: "p", gain: 11.05 }]);
  assert.deepEqual(calculateParticipantBalance(0.75, [0.25, 0.3]), { amountDue: 0.75, amountPaid: 0.55, balance: 0.2 });
});

test("activity product cost is optional and defaults to zero", () => {
  assert.equal(normalizeOptionalActivityCost(undefined), 0);
  assert.equal(normalizeOptionalActivityCost(null), 0);
  assert.equal(normalizeOptionalActivityCost("  "), 0);
  assert.equal(normalizeOptionalActivityCost("1.25"), 1.25);
  assert.throws(() => normalizeOptionalActivityCost("-1"), RangeError);
});

test("activity profit includes all registered activity income and product sales", () => {
  assert.equal(calculateActivityProfit(
    { income: "100.00", costs: "20.00" },
    [{ quantity: 2, unitCost: "5.00", unitPrice: "15.00" }]
  ), 100);
  assert.equal(calculateActivityProfit({ income: "10.00", costs: "20.00" }, []), -10);
  assert.equal(summarizeActivityFinancials({ income: "10.00", costs: "20.00" }, []).gain, -10);
});

test("activity financial summary separates direct amounts and sales, then reconciles the gain", () => {
  const summary = summarizeActivityFinancials(
    { income: "100.00", costs: "20.00" },
    [
      { quantity: 2, unitCost: "5.00", unitPrice: "15.00" },
      { quantity: 1, unitCost: "3.00", unitPrice: "7.00" }
    ]
  );

  assert.deepEqual(summary, {
    directIncome: 100,
    activityGain: 80,
    salesIncome: 37,
    salesGain: 24,
    totalIncome: 137,
    directCosts: 20,
    salesCosts: 13,
    totalCosts: 33,
    gain: 104
  });
});

test("activity summaries reconcile the displayed Tamales and Finca figures", () => {
  const tamales = summarizeActivityFinancials(
    { income: "840000.00", costs: "700000.00" },
    [{ quantity: 1, unitCost: "0.00", unitPrice: "825000.00" }]
  );
  const finca = summarizeActivityFinancials(
    { income: "0.00", costs: "2341000.00" },
    [{ quantity: 1, unitCost: "0.00", unitPrice: "1318500.00" }]
  );
  assert.equal(tamales.activityGain, 140000);
  assert.equal(tamales.salesGain, 825000);
  assert.equal(tamales.gain, 965000);
  assert.equal(finca.gain, -1022500);
  assert.equal(tamales.gain + finca.gain, -57500);
});

test("activity gain allocation uses current direct and sale income and costs", () => {
  const gains = calculateActivityParticipantGains(
    {
      income: "100.00", costs: "20.00",
      sales: [{ quantity: 2, unitCost: "5.00", unitPrice: "15.00" }]
    },
    [{ memberId: "member-1" }, { memberId: "member-2" }],
    new Map([["member-1", 100], ["member-2", 300]])
  );

  assert.deepEqual(gains, [
    { memberId: "member-1", gain: 50 },
    { memberId: "member-2", gain: 50 }
  ]);
});

test("activity closure allows pending balances but requires reconciled participant gains", () => {
  const closedReady = inspectActivityClosure({
    income: "100.00", costs: "20.00", participantCost: "10.00",
    participants: [{ memberId: "member-1", gain: "96.00", payments: [{ amount: "10.00" }] }],
    sales: [{ id: "sale-1", memberId: "member-2", product: "Producto", quantity: 2, unitCost: "2.00", unitPrice: "10.00", payments: [{ amount: "20.00" }] }]
  });
  assert.equal(closedReady.canClose, true);
  assert.equal(closedReady.financialSummary.salesGain, 16);
  assert.equal(closedReady.financialSummary.gain, 96);
  assert.deepEqual(closedReady.blockers, []);

  const blocked = inspectActivityClosure({
    income: "100.00", costs: "20.00", participantCost: "10.00",
    participants: [{ memberId: "member-1", gain: "90.00", payments: [] }],
    sales: [{ id: "sale-1", memberId: "member-2", product: "Producto", quantity: 2, unitCost: "2.00", unitPrice: "10.00", payments: [{ amount: "5.00" }] }]
  });
  assert.equal(blocked.canClose, false);
  assert.equal(blocked.pendingParticipants[0].balance, 10);
  assert.equal(blocked.pendingSales[0].balance, 15);
  assert.equal(blocked.gainDifference, 6);
  assert.equal(blocked.blockers.length, 1);

  const pending = inspectActivityClosure({
    income: "100.00", costs: "20.00", participantCost: "10.00",
    participants: [{ memberId: "member-1", gain: "96.00", payments: [] }],
    sales: [{ id: "sale-1", memberId: "member-2", product: "Producto", quantity: 2, unitCost: "2.00", unitPrice: "10.00", payments: [{ amount: "5.00" }] }]
  });
  assert.equal(pending.canClose, true);
  assert.equal(pending.pendingParticipants[0].balance, 10);
  assert.equal(pending.pendingSales[0].balance, 15);
  assert.deepEqual(pending.receivables, { participantsPending: 10, salesPending: 15, totalPending: 25 });
  assert.deepEqual(pending.blockers, []);

  const loss = inspectActivityClosure({
    income: "10.00", costs: "20.00", participantCost: "0.00",
    participants: [{ memberId: "member-1", gain: "0.00", payments: [] }], sales: []
  });
  assert.equal(loss.financialSummary.gain, -10);
  assert.equal(loss.canClose, true);
});

test("sale amounts reject invalid quantities and totals beyond the database limit", () => {
  for (const quantity of [0, -1, 1.5, 2147483648]) {
    assert.throws(() => calculateSaleTotals({ quantity, unitCost: 1, unitPrice: 1 }), RangeError);
  }
  assert.throws(() => calculateSaleTotals({ quantity: 2, unitCost: "999999999999.99", unitPrice: 0 }), RangeError);
  assert.throws(() => calculateActivityTotals({ income: "999999999999.99", costs: 0 }, [{ quantity: 1, unitCost: 0, unitPrice: 0.01 }]), RangeError);
});

test("pending sales are listed once for each buyer, independently of activity participation", () => {
  const buyer = { id: "buyer", firstName: "Comprador" };
  const sale = {
    id: "sale-1", activityId: "activity-1", activity: { name: "Actividad" },
    member: buyer, product: "Producto", quantity: 2, unitCost: "1.00", unitPrice: "5.00",
    payments: [{ amount: "3.00" }]
  };
  assert.deepEqual(pendingSaleDebts([sale, { ...sale, id: "paid", payments: [{ amount: "10.00" }] }]), [{
    member: buyer,
    detail: {
      saleId: "sale-1", activityId: "activity-1", name: "Actividad", product: "Producto",
      quantity: 2, amountDue: 10, amountPaid: 3, pending: 7
    }
  }]);
  assert.deepEqual(pendingSaleDebts([]), []);
});

test("sale snapshots catalog values, preserves prior prices and rejects excess payments", () => {
  const product = { name: "Rifa", unitCost: "2.00", unitPrice: "5.00" };
  const sale = snapshotSaleProduct(product, 3, 4);
  product.name = "Nuevo nombre";
  product.unitCost = "4.00";
  product.unitPrice = "9.00";
  assert.deepEqual(sale, { product: "Rifa", quantity: 3, unitCost: "2.00", unitPrice: "5.00" });
  assert.deepEqual(calculateSaleTotals(sale), { cost: 6, price: 15 });
  assert.throws(() => snapshotSaleProduct(product, 1, 10), /abono supera/);
});

test("sale snapshots allow a custom unit price", () => {
  const sale = snapshotSaleProduct({ name: "Rifa", unitCost: "2.00", unitPrice: "5.00" }, 3, 0, 4.25);
  assert.deepEqual(sale, { product: "Rifa", quantity: 3, unitCost: "2.00", unitPrice: 4.25 });
  assert.deepEqual(calculateSaleTotals(sale), { cost: 6, price: 12.75 });
});

test("initial sale payment is allocated across product lines in order", () => {
  assert.deepEqual(allocateInitialSalePayment([30, 50, 20], 65), [30, 35, 0]);
});

test("initial sale payment cannot exceed the combined product total", () => {
  assert.throws(() => allocateInitialSalePayment([30, 50], 80.01), /supera el valor total/);
});
