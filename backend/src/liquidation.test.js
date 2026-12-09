import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSettlementMatches,
  calculateSettlement,
  loadSettlement,
  recalculateActivityParticipantGains,
  reopenSettlement,
  saveProvisionalSettlement,
  saveSettlement
} from "./liquidation.js";
import {
  calculateConceptShares,
  calculateDistributionMetrics,
  normalizeLiquidationConfig
} from "./liquidation-distribution.js";

const member = (id, role = "SOCIO", userId = null) => ({ id, role, userId, vigenciaId: "v", firstName: id, lastName: "", document: id });
const base = () => ({
  members: [member("a", "ADMINISTRADOR", "admin"), member("b")],
  savings: [{ memberId: "a", amount: "100.00" }, { memberId: "b", amount: "100.00" }],
  activities: [], payments: [], loans: [], fees: [], distributions: [], otherDebts: []
});

test("valida métodos configurables y porcentajes exactos por concepto", () => {
  assert.equal(normalizeLiquidationConfig().concepts.savings.method, "NO_DISTRIBUTION");
  const config = normalizeLiquidationConfig({
    concepts: {
      savings: { method: "MIXED", solidarityPercent: 40, proportionalPercent: 60 },
      loans: { method: "HYBRID", savingsPercent: 80, compliancePercent: 20 },
      raffles: { method: "RECORDED_DISTRIBUTIONS" },
      activities: {
        method: "PERMANENCE_POINTS",
        weights: { seniority: 40, contributions: 40, participation: 20 }
      }
    }
  });
  assert.equal(config.concepts.savings.solidarityPercent, 40);
  assert.equal(config.concepts.loans.compliancePercent, 20);
  assert.equal(config.concepts.raffles.method, "RECORDED_DISTRIBUTIONS");
  assert.throws(() => normalizeLiquidationConfig({
    concepts: { savings: { method: "MIXED", solidarityPercent: 40, proportionalPercent: 50 } }
  }), /exactamente 100/);
  assert.throws(() => normalizeLiquidationConfig({
    concepts: { activities: { method: "PERMANENCE_POINTS", weights: { seniority: 40, contributions: 40, participation: 10 } } }
  }), /exactamente 100/);
});

test("ofrece partes iguales y no aplica sin recalcular ganancias ya asignadas", () => {
  const config = normalizeLiquidationConfig({ concepts: {
    savings: { method: "NO_DISTRIBUTION" },
    loans: { method: "EQUAL_PARTS" },
    raffles: { method: "RECORDED_DISTRIBUTIONS" },
    activities: { method: "NO_DISTRIBUTION" }
  } });
  const metrics = { savings: [1, 3], averageMonthlyBalance: [0, 0], timeWeightedSavings: [0n, 0n] };

  assert.equal(config.concepts.savings.method, "NO_DISTRIBUTION");
  assert.equal(config.concepts.raffles.method, "RECORDED_DISTRIBUTIONS");
  assert.deepEqual(calculateConceptShares(10_001, config.concepts.loans, metrics, [0, 1]), [5_001, 5_000]);
  assert.deepEqual(calculateConceptShares(10_000, config.concepts.activities, metrics, [0, 1]), [0, 0]);
});

test("distribuye partes mixtas sin perder centavos y según socios elegibles", () => {
  const amounts = calculateConceptShares(10_000, {
    method: "MIXED", solidarityPercent: 40, proportionalPercent: 60
  }, { savings: [10_000, 30_000, 0] }, [0, 1]);

  assert.deepEqual(amounts, [3_500, 6_500, 0]);
  assert.equal(amounts.reduce((sum, amount) => sum + amount, 0), 10_000);
});

test("aplica saldo promedio, ahorro ponderado, puntos e híbrido", () => {
  const metrics = {
    savings: [10_000, 30_000],
    averageMonthlyBalance: [30_000, 10_000],
    timeWeightedSavings: [20_000n, 10_000n],
    seniorityPoints: [10_000, 0],
    contributionPoints: [0, 10_000],
    participationPoints: [5_000, 5_000],
    compliancePoints: [0, 10_000]
  };
  assert.deepEqual(calculateConceptShares(10_000, { method: "TIME_WEIGHTED_SAVINGS" }, metrics, [0, 1]), [6_667, 3_333]);
  assert.deepEqual(calculateConceptShares(10_000, {
    method: "PERMANENCE_POINTS", weights: { seniority: 50, contributions: 50, participation: 0 }
  }, metrics, [0, 1]), [5_000, 5_000]);
  assert.deepEqual(calculateConceptShares(10_000, {
    method: "HYBRID", savingsPercent: 70, compliancePercent: 30
  }, metrics, [0, 1]), [1_750, 8_250]);
});

test("calcula saldo promedio, permanencia, aportes por período y participación", () => {
  const metrics = calculateDistributionMetrics({
    members: [
      { id: "a", joinedAt: new Date("2026-01-01T00:00:00.000Z") },
      { id: "b", joinedAt: new Date("2026-01-01T00:00:00.000Z") }
    ],
    savings: [
      { memberId: "a", amount: "100.00", date: new Date("2026-01-01T00:00:00.000Z") },
      { memberId: "b", amount: "100.00", date: new Date("2026-01-16T00:00:00.000Z") }
    ],
    activities: [{ id: "activity-1", date: new Date("2026-01-20T00:00:00.000Z"), participants: [{ memberId: "a" }] }],
    vigencia: {
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      lastPaymentDate: new Date("2026-01-31T00:00:00.000Z"),
      collectionFrequencyDays: 15
    },
    asOf: new Date("2026-01-31T00:00:00.000Z")
  });

  assert.equal(metrics.averageMonthlyBalance[0], 10_000);
  assert.equal(metrics.averageMonthlyBalance[1], 5_161);
  assert.equal(metrics.timeWeightedSavings[0], 310_000n);
  assert.equal(metrics.timeWeightedSavings[1], 160_000n);
  assert.equal(metrics.seniorityPoints[0], 10_000);
  assert.equal(metrics.contributionPoints[0], 3_333);
  assert.equal(metrics.participationPoints[0], 10_000);
  assert.equal(metrics.participationPoints[1], 0);
});

test("reparte sin crear dinero y suma premios, reparto y comisión mensual a sus destinatarios", () => {
  const data = base();
  data.activities = [{ id: "activity-1", name: "Actividad", income: "100.00", participantCost: "20.00", participants: [{ memberId: "b", gain: "120.00", payments: [{ amount: "5.00" }] }], sales: [{ id: "sale-1", memberId: "b", quantity: 2, unitPrice: "10.00", payments: [{ amount: "3.00" }] }] }];
  data.payments = [{ interest: "100.00" }];
  data.distributions = [
    { id: "1", type: "ADMINISTRADOR", userId: "admin", amount: "3.00" },
    { id: "2", type: "GANADOR", memberId: "a", amount: "40.00" },
    { id: "3", type: "SOCIO", memberId: "b", amount: "57.00" }
  ];
  const result = calculateSettlement(data);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.items[0].finalAmount, "198.10");
  assert.equal(result.items[1].finalAmount, "289.90");
  assert.equal(result.items[0].adminCommission, "9.60");
  assert.equal(result.items[1].raffleGain, "57.00");
  assert.equal(result.items[1].activityDebtDiscounted, "15.00");
  assert.equal(result.items[1].salesDebtDiscounted, "17.00");
  assert.equal(result.items[1].totalDiscountsApplied, "32.00");
  assert.equal(result.items[1].totalPendingPayable, "0.00");
  assert.equal(result.items[1].outstandingActivity, "0.00");
  assert.equal(result.items[1].outstandingSales, "0.00");
  assert.equal(
    Number(result.items[1].savings) + Number(result.items[1].totalGain) - Number(result.items[1].totalDiscountsApplied),
    Number(result.items[1].finalAmount)
  );
  assert.equal(result.totalProfit, "220.00");
});

test("aplica saldos disponibles a las obligaciones y conserva lo que no alcanza como pendiente", () => {
  const data = base();
  data.members = [member("b")];
  data.savings = [{ memberId: "b", amount: "10.00" }];
  data.activities = [{
    id: "activity-1", name: "Actividad", income: "0.00", participantCost: "20.00",
    participants: [{ memberId: "b", gain: "0.00", payments: [] }],
    sales: [{ id: "sale-1", memberId: "b", quantity: 2, unitPrice: "10.00", payments: [] }]
  }];
  const result = calculateSettlement(data);
  const item = result.items[0];
  assert.equal(item.activityDebtDiscounted, "10.00");
  assert.equal(item.salesDebtDiscounted, "0.00");
  assert.equal(item.outstandingActivity, "10.00");
  assert.equal(item.outstandingSales, "20.00");
  assert.equal(item.totalPendingPayable, "30.00");
  assert.equal(item.finalAmount, "0.00");
});

test("descuenta obligaciones manuales solo cuando puede saldarlas por completo", () => {
  const data = base();
  data.members = [member("b")];
  data.savings = [{ memberId: "b", amount: "10.00" }];
  data.otherDebts = [
    { id: "debt-1", memberId: "b", amount: "7.00", status: "PENDIENTE" },
    { id: "debt-2", memberId: "b", amount: "8.00", status: "PENDIENTE" },
    { id: "debt-3", memberId: "b", amount: "100.00", status: "PAGADA" }
  ];
  const item = calculateSettlement(data).items[0];
  assert.equal(item.otherDebtDiscounted, "7.00");
  assert.equal(item.outstandingOther, "8.00");
  assert.equal(item.totalPendingPayable, "8.00");
  assert.equal(item.finalAmount, "3.00");
  assert.deepEqual(item.otherDebtPayments.map((payment) => payment.debtId), ["debt-1"]);

  const updatedDebts = [];
  return saveSettlement({
    raffleMemberPayment: { updateMany: async () => ({ count: 1 }) },
    loan: { updateMany: async () => ({ count: 1 }) },
    loanPayment: { create: async () => ({}) },
    activityParticipantPayment: { create: async () => ({}) },
    activitySalePayment: { create: async () => ({}) },
    debt: { updateMany: async ({ where, data: update }) => {
      updatedDebts.push({ where, data: update });
      return { count: 1 };
    } },
    liquidation: { create: async () => ({}) },
    vigencia: { updateMany: async () => ({ count: 1 }) }
  }, {
    blockers: [], vigencia: { id: "v", year: 2026, status: "ABIERTA" }, fees: [], loans: [], items: [item]
  }, "admin-user").then(() => assert.deepEqual(updatedDebts, [
    { where: { id: "debt-1", memberId: "b", status: "PENDIENTE", deletedAt: null, amount: "7.00" }, data: { status: "DESCONTADA" } }
  ]));
});

test("registra los pagos automáticos de actividades y ventas con el usuario liquidador", async () => {
  const recorded = [];
  let savedLiquidation;
  const tx = {
    raffleMemberPayment: { updateMany: async () => ({ count: 1 }) },
    loan: { updateMany: async () => ({ count: 1 }) },
    loanPayment: { create: async () => ({}) },
    activityParticipantPayment: { create: async ({ data }) => recorded.push({ type: "activity", ...data }) },
    activitySalePayment: { create: async ({ data }) => recorded.push({ type: "sale", ...data }) },
    debt: { updateMany: async () => ({ count: 1 }) },
    liquidation: { create: async ({ data }) => { savedLiquidation = data; return {}; } },
    vigencia: { updateMany: async () => ({ count: 1 }) }
  };
  await saveSettlement(tx, {
    blockers: [],
    vigencia: { id: "v", year: 2026, status: "ABIERTA" },
    distributionConfig: { version: 1, concepts: { loans: { method: "HYBRID" } } },
    distributionDetails: { version: 1, calculatedAt: "2026-12-07T12:00:00.000Z" },
    fees: [],
    loans: [],
    items: [{
      memberId: "member-1",
      savings: "20.00",
      activityGain: "0.00",
      loanGain: "0.00",
      raffleGain: "0.00",
      adminCommission: "0.00",
      raffleFeesDiscounted: "0.00",
      debtsDiscounted: "20.00",
      finalAmount: "0.00",
      roleSnapshot: "SOCIO",
      totalGain: "0.00",
      totalDiscountsApplied: "20.00",
      totalPendingPayable: "0.00",
      loanPayments: [],
      activityPayments: [{ activityId: "activity-1", memberId: "member-1", amount: 1200 }],
      salesPayments: [{ saleId: "sale-1", amount: 800 }],
      otherDebtPayments: []
    }]
  }, "admin-user");

  assert.deepEqual(recorded, [
    {
      type: "activity", activityId: "activity-1", memberId: "member-1", amount: "12.00",
      observations: "Descuento automático en liquidación de vigencia 2026", recordedById: "admin-user"
    },
    {
      type: "sale", saleId: "sale-1", amount: "8.00",
      observations: "Descuento automático en liquidación de vigencia 2026", recordedById: "admin-user"
    }
  ]);
  assert.equal(savedLiquidation.totalGain, "0.00");
  assert.equal(savedLiquidation.totalDiscountsApplied, "20.00");
  assert.equal(savedLiquidation.totalPendingPayable, "0.00");
  assert.equal(savedLiquidation.distributionConfigSnapshot.concepts.loans.method, "HYBRID");
  assert.equal(savedLiquidation.calculatedAt.toISOString(), "2026-12-07T12:00:00.000Z");
  assert.equal(savedLiquidation.calculatedById, "admin-user");
});

test("incluye y reparte en el cierre los intereses descontados, con descuentos de rifa primero", () => {
  const data = base();
  data.savings = [{ memberId: "a", amount: "100.00" }];
  data.fees = [{ id: "f", memberId: "a", amount: "20.00", discountedAmount: "0.00" }];
  data.loans = [{ id: "l", memberId: "a", balance: "50.00", pendingInterest: "10.00" }];
  const result = calculateSettlement(data);
  assert.equal(result.items[0].raffleFeesDiscounted, "20.00");
  assert.equal(result.items[0].loanDebtDiscounted, "60.00");
  assert.equal(result.items[0].finalAmount, "30.00");
  assert.equal(result.items[0].loanPayments[0].interest, 1000);
  assert.equal(result.collectedInterest, "10.00");
  assert.equal(result.items[0].adminCommission, "0.30");
});

test("aplica la configuración mixta a las ganancias netas de préstamos", () => {
  const data = base();
  data.savings = [{ memberId: "a", amount: "100.00" }, { memberId: "b", amount: "300.00" }];
  data.payments = [{ interest: "100.00" }];
  const result = calculateSettlement({
    ...data,
    rates: { activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0 },
    distributionConfig: normalizeLiquidationConfig({
      concepts: { loans: { method: "MIXED", solidarityPercent: 40, proportionalPercent: 60 } }
    })
  });

  assert.equal(result.items[0].loanGain, "35.00");
  assert.equal(result.items[1].loanGain, "65.00");
});

test("reparte intereses por partes iguales entre todos los socios sin exigir ahorros", () => {
  const data = base();
  data.savings = [];
  data.payments = [{ interest: "100.00" }];
  const result = calculateSettlement({
    ...data,
    rates: { activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0 },
    distributionConfig: normalizeLiquidationConfig({
      concepts: { loans: { method: "EQUAL_PARTS" } }
    })
  });

  assert.equal(result.items[0].loanGain, "50.00");
  assert.equal(result.items[1].loanGain, "50.00");
  assert.deepEqual(result.blockers, []);
});

test("reparte ganancias de actividades por igual solo entre sus participantes", () => {
  const data = base();
  const members = [...data.members, member("c")];
  const savings = [
    { memberId: "a", amount: "100.00" },
    { memberId: "b", amount: "300.00" },
    { memberId: "c", amount: "1000.00" }
  ];
  const activities = recalculateActivityParticipantGains(members, savings, [{
    id: "activity-1", name: "Actividad", income: "100.00", costs: "0.00", participantCost: "0.00",
    participants: [{ memberId: "a", gain: "0.00", payments: [] }, { memberId: "b", gain: "0.00", payments: [] }],
    sales: []
  }]);
  const result = calculateSettlement({
    ...data,
    members,
    savings,
    activities,
    rates: { activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0 },
    distributionConfig: normalizeLiquidationConfig({ concepts: { activities: { method: "EQUAL_PARTS" } } })
  });

  assert.deepEqual(result.items.map((item) => item.activityGain), ["50.00", "50.00", "0.00"]);
  assert.deepEqual(result.blockers, []);
});

test("la exclusión por pago tardío solo afecta la liquidación y conserva la ganancia retenida", () => {
  const result = calculateSettlement({
    ...base(),
    activities: [{
      id: "activity-1", name: "Actividad", income: "100.00", costs: "0.00", participantCost: "0.00", sales: [],
      participants: [
        { memberId: "a", gain: "50.00", payments: [] },
        { memberId: "b", gain: "50.00", payments: [] }
      ]
    }],
    distributions: [{ id: "raffle-win", type: "GANADOR", memberId: "b", amount: "25.00" }],
    rates: { activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0 },
    distributionConfig: normalizeLiquidationConfig({ concepts: { activities: { method: "EQUAL_PARTS" } } }),
    excludedMemberIds: new Set(["b"])
  });

  assert.equal(result.items.find((item) => item.memberId === "b").liquidationIncluded, false);
  assert.equal(result.items.find((item) => item.memberId === "b").savings, "0.00");
  assert.equal(result.items.find((item) => item.memberId === "b").activityGain, "0.00");
  assert.equal(result.items.find((item) => item.memberId === "b").finalAmount, "0.00");
  assert.equal(result.items.find((item) => item.memberId === "a").activityGain, "50.00");
  assert.equal(result.financialSummary.gananciasActividadRetenidasPorExclusion, "50.00");
  assert.equal(result.financialSummary.gananciasRifas, "25.00");
  assert.equal(result.items.find((item) => item.memberId === "b").raffleGain, "0.00");
  assert.equal(result.financialReconciliation.passed, true);
  assert.deepEqual(result.blockers, []);
});

test("liquidación recalcula ganancias de actividades con las ventas actuales", () => {
  const data = base();
  data.savings = [{ memberId: "a", amount: "100.00" }, { memberId: "b", amount: "300.00" }];
  data.activities = recalculateActivityParticipantGains(data.members, data.savings, [{
    id: "activity-1", name: "Actividad", income: "100.00", costs: "20.00", participantCost: "0.00",
    sales: [{ id: "sale-1", memberId: "b", quantity: 2, unitCost: "5.00", unitPrice: "15.00", payments: [] }],
    participants: [
      { memberId: "a", gain: "0.00", payments: [] },
      { memberId: "b", gain: "0.00", payments: [] }
    ]
  }]);
  const result = calculateSettlement({
    ...data,
    rates: { activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0 }
  });

  assert.equal(result.items[0].activityGain, "25.00");
  assert.equal(result.items[1].activityGain, "75.00");
  assert.equal(result.totalProfit, "100.00");
  assert.equal(result.financialSummary.gananciasActividades, "100.00");
  assert.equal(result.financialSummary.activityIncome, "130.00");
  assert.equal(result.financialSummary.activityCosts, "30.00");
  assert.equal(result.financialReconciliation.passed, true);
  assert.deepEqual(result.blockers, []);
});

test("liquidación concilia una actividad cuya ganancia consolidada es negativa", () => {
  const members = [member("a")];
  const savings = [{ memberId: "a", amount: "100.00" }];
  const activities = recalculateActivityParticipantGains(members, savings, [{
    id: "loss-activity", name: "Actividad con pérdida", income: "10.00", costs: "20.00", participantCost: "0.00",
    sales: [], participants: [{ memberId: "a", gain: "0.00", payments: [] }]
  }]);
  const result = calculateSettlement({
    ...base(), members, savings, activities,
    rates: { activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0 }
  });

  assert.equal(activities[0].participants[0].gain, "0.00");
  assert.equal(activities[0].unallocatedActivityProfit, "0.00");
  assert.equal(result.financialSummary.gananciasActividades, "-10.00");
  assert.equal(result.totalProfit, "-10.00");
  assert.equal(result.financialReconciliation.passed, true);
  assert.deepEqual(result.blockers, []);
});

test("bloquea utilidad de actividad sin participantes activos en lugar de omitirla", () => {
  const data = base();
  data.members = [member("a")];
  data.savings = [{ memberId: "a", amount: "100.00" }];
  data.activities = recalculateActivityParticipantGains(data.members, data.savings, [{
    id: "activity-1", name: "Actividad", income: "100.00", costs: "20.00", participantCost: "0.00",
    sales: [{ id: "sale-1", memberId: "a", quantity: 2, unitCost: "5.00", unitPrice: "15.00", payments: [] }],
    participants: []
  }]);
  const result = calculateSettlement(data);

  assert.equal(result.totalProfit, "100.00");
  assert.match(result.blockers.join(" "), /sin ganancias asignadas a socios activos/);
});

test("no aplica conserva valores de actividades y el reparto base de préstamos", () => {
  const data = base();
  data.savings = [{ memberId: "a", amount: "100.00" }, { memberId: "b", amount: "300.00" }];
  data.activities = [{
    id: "activity-1", name: "Actividad", income: "100.00", costs: "0.00", participantCost: "0.00",
    participants: [
      { memberId: "a", gain: "40.00", payments: [] },
      { memberId: "b", gain: "60.00", payments: [] }
    ], sales: []
  }];
  data.payments = [{ interest: "100.00" }];
  const result = calculateSettlement({
    ...data,
    rates: { activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0 },
    distributionConfig: normalizeLiquidationConfig({ concepts: {
      loans: { method: "NO_DISTRIBUTION" },
      activities: { method: "NO_DISTRIBUTION" }
    } })
  });

  assert.equal(result.items[0].activityGain, "40.00");
  assert.equal(result.items[1].activityGain, "60.00");
  assert.equal(result.items[0].loanGain, "25.00");
  assert.equal(result.items[1].loanGain, "75.00");
});

test("informa deuda sin cubrir y distribuye centavos sin pérdida", () => {
  const data = base();
  data.savings = [{ memberId: "a", amount: "0.01" }, { memberId: "b", amount: "0.01" }];
  data.payments = [{ interest: "0.03" }];
  data.loans = [{ id: "l", memberId: "b", balance: "100.00", pendingInterest: "0.00" }];
  const result = calculateSettlement(data);
  assert.equal(result.items[0].loanGain, "0.02");
  assert.equal(result.items[1].loanGain, "0.01");
  assert.equal(result.items[1].outstandingLoan, "99.98");
});

test("bloquea distribuciones de administradores sin socio activo vinculado", () => {
  const data = base();
  data.distributions = [{ id: "x", type: "ADMINISTRADOR", userId: "unknown", amount: "3.00" }];
  assert.match(calculateSettlement(data).blockers[0], /sin socio activo|no tiene un socio activo/);
});

test("no distribuye ahorros de socios inactivos ni descuenta préstamos de otra vigencia sin revisión", () => {
  const data = base();
  data.savings.push({ memberId: "inactivo", amount: "20.00" });
  data.loans = [{ id: "otro", memberId: "a", vigenciaId: "anterior", balance: "1.00", pendingInterest: "2.00" }];
  const result = calculateSettlement(data);
  assert.equal(result.blockers.length, 2);
  assert.match(result.blockers.join(" "), /otra vigencia/);
});

test("bloquea intereses sin ahorros y comisiones sin administrador activo", () => {
  const data = base();
  data.members = [member("b")];
  data.savings = [];
  data.payments = [{ interest: "10.00" }];
  const result = calculateSettlement(data);
  assert.equal(result.blockers.length, 2);
});

test("calcula las comisiones por concepto con los porcentajes de la vigencia y deja nota detallada", () => {
  const data = base();
  data.activities = [{
    income: "1890000.00", costs: "0.00", participantCost: "0.00", sales: [],
    participants: [{ memberId: "b", gain: "1890000.00", payments: [] }]
  }];
  data.payments = [{ interest: "50.00" }];
  data.loans = [{ id: "loan", memberId: "b", vigenciaId: "v", generatedInterest: "100.00", balance: "0.00", pendingInterest: "0.00" }];
  const result = calculateSettlement({
    ...data,
    rates: { activityCommissionPercent: 10, loanCommissionPercent: 20, raffleCommissionPercent: 5 }
  });
  assert.equal(result.commissionDetails.activity.calculated, "189000.00");
  assert.equal(result.commissionDetails.loan.calculated, "10.00");
  assert.equal(result.commissionDetails.loan.base, "50.00");
  assert.equal(result.commissionTotal, "189010.00");
  assert.match(result.commissionNote, /Actividades: 10%/);
  assert.match(result.commissionNote, /189\.000,00/);
  assert.match(result.commissionNote, /1\.890\.000,00/);
  assert.match(result.commissionNote, /Préstamos: 20%/);
  assert.match(result.commissionNote, /Rifas: porcentaje aplicado/);
});

test("bloquea una comisión de actividades que excede las ganancias sin descontarla de ahorros", () => {
  const data = base();
  data.activities = [{
    income: "100.00", costs: "0.00", participantCost: "0.00", sales: [],
    participants: [{ memberId: "b", gain: "5.00", payments: [] }]
  }];
  const result = calculateSettlement({
    ...data,
    rates: { activityCommissionPercent: 10, loanCommissionPercent: 0, raffleCommissionPercent: 0 }
  });
  assert.equal(result.commissionDetails.activity.calculated, "10.00");
  assert.equal(result.commissionDetails.activity.applied, "5.00");
  assert.match(result.blockers.join(" "), /supera la ganancia disponible/);
  assert.equal(result.items[0].savings, "100.00");
});

test("la vista previa detecta cambios y advierte sorteos abiertos sin bloquearlos", async () => {
  const data = base();
  const tx = {
    vigencia: { findFirst: async () => ({ id: "v", year: 2026, status: "ABIERTA" }) },
    member: { findMany: async () => data.members },
    saving: { findMany: async () => data.savings },
    activity: { findMany: async () => data.activities },
    loanPayment: { findMany: async () => data.payments },
    loan: { findMany: async () => data.loans },
    debt: { findMany: async () => data.otherDebts },
    raffleMemberPayment: { findMany: async () => data.fees },
    raffleProgramDistribution: { findMany: async () => data.distributions },
    raffleMonth: { findMany: async () => [], count: async () => 1 },
    raffle: { findMany: async () => [] },
    liquidation: { count: async () => 0 }
  };
  const before = await loadSettlement(tx, "v");
  const repeated = await loadSettlement(tx, "v");
  assert.equal(before.fingerprint, repeated.fingerprint);
  data.savings[0].amount = "101.00";
  const after = await loadSettlement(tx, "v");
  assert.notEqual(before.fingerprint, after.fingerprint);
  assert.equal(before.notices.length, 1);
  assert.equal(before.blockers.length, 0);
});

test("loadSettlement reconcilia ganancias de actividades con ventas actuales", async () => {
  const data = base();
  data.savings = [{ memberId: "a", amount: "100.00" }, { memberId: "b", amount: "300.00" }];
  data.activities = [{
    id: "activity-1", name: "Actividad", income: "100.00", costs: "20.00", participantCost: "0.00",
    participants: [
      { memberId: "a", gain: "0.00", payments: [] },
      { memberId: "b", gain: "0.00", payments: [] }
    ],
    sales: [{ id: "sale-1", memberId: "b", quantity: 2, unitCost: "5.00", unitPrice: "15.00", payments: [] }]
  }];
  const tx = {
    vigencia: { findFirst: async () => ({
      id: "v", year: 2026, status: "ABIERTA", startDate: new Date("2026-01-01"),
      lastPaymentDate: new Date("2026-12-31"), collectionFrequencyDays: 15,
      activityCommissionPercent: 0, loanCommissionPercent: 0, raffleCommissionPercent: 0
    }) },
    member: { findMany: async () => data.members },
    saving: { findMany: async () => data.savings },
    activity: { findMany: async () => data.activities },
    loanPayment: { findMany: async () => [] },
    loan: { findMany: async () => [] },
    debt: { findMany: async () => [] },
    raffleMemberPayment: { findMany: async () => [] },
    raffleProgramDistribution: { findMany: async () => [] },
    raffleMonth: { findMany: async () => [], count: async () => 0 },
    raffle: { findMany: async () => [] },
    liquidation: { count: async () => 0 }
  };

  const result = await loadSettlement(tx, "v");
  assert.equal(result.items[0].activityGain, "25.00");
  assert.equal(result.items[1].activityGain, "75.00");
  assert.equal(result.totalProfit, "100.00");
  assert.deepEqual(result.blockers, []);
});

test("loadSettlement aplica la última decisión anual guardada en auditoría", async () => {
  const data = base();
  const tx = {
    vigencia: { findFirst: async () => ({ id: "v", year: 2026, status: "ABIERTA" }) },
    member: { findMany: async () => data.members },
    saving: { findMany: async () => data.savings },
    activity: { findMany: async () => [] },
    loanPayment: { findMany: async () => [] },
    loan: { findMany: async () => [] },
    debt: { findMany: async () => [] },
    raffleMemberPayment: { findMany: async () => [] },
    raffleProgramDistribution: { findMany: async () => [] },
    raffleMonth: { findMany: async () => [], count: async () => 0 },
    raffle: { findMany: async () => [] },
    liquidation: { count: async () => 0 },
    auditLog: { findMany: async ({ where }) => {
      assert.equal(where.entity, "raffle_liquidation");
      assert.equal(where.entityId.startsWith, "v:");
      return [{ entityId: "v:b", metadata: { include: false }, createdAt: new Date("2026-05-29T12:00:00Z") }];
    } }
  };

  const result = await loadSettlement(tx, "v");
  const excluded = result.items.find((item) => item.memberId === "b");
  assert.equal(excluded.liquidationIncluded, false);
  assert.equal(excluded.savings, "0.00");
  assert.equal(excluded.finalAmount, "0.00");
  assert.equal(result.financialSummary.totalAhorrado, "200.00");
  assert.equal(result.financialSummary.ahorrosExcluidosLiquidacion, "100.00");
  assert.equal(result.totalSavings, "100.00");
  assert.deepEqual(result.blockers, []);
});

test("bloquea actividad rentable sin participantes y conserva la diferencia visible", () => {
  const result = calculateSettlement({
    ...base(),
    members: [member("a")],
    savings: [{ memberId: "a", amount: "100.00" }],
    activities: recalculateActivityParticipantGains([member("a")], [{ memberId: "a", amount: "100.00" }], [{
      id: "activity-1", name: "Actividad", income: "100.00", costs: "20.00", participants: [],
      sales: [{ id: "sale-1", memberId: "a", quantity: 2, unitCost: "5.00", unitPrice: "15.00", payments: [] }]
    }])
  });

  assert.equal(result.totalProfit, "100.00");
  assert.match(result.blockers.join(" "), /tiene ganancias por 100\.00 sin ganancias asignadas/);
  assert.equal(result.financialReconciliation.passed, false);
  assert.equal(result.financialReconciliation.checks.find((item) => item.concept === "activities").difference, "100.00");
});

test("guarda una liquidación pendiente sin aplicar pagos ni cerrar la vigencia", async () => {
  const calls = [];
  const tx = {
    liquidation: { create: async ({ data }) => calls.push({ type: "liquidation", data }) },
    vigencia: { updateMany: async (args) => { calls.push({ type: "vigencia", ...args }); return { count: 1 }; } }
  };
  const distributionConfig = { version: 1, concepts: { loans: { method: "HYBRID", savingsPercent: 80, compliancePercent: 20 } } };
  const distributionDetails = { version: 1, calculatedAt: "2026-12-07T12:00:00.000Z", concepts: { loans: { total: "10.00" } } };
  await saveProvisionalSettlement(tx, {
    blockers: [],
    vigencia: { id: "v", status: "ABIERTA" },
    commissionNote: "Nota",
    distributionConfig, distributionDetails, calculatedById: "admin-user",
    items: [{ memberId: "m", savings: "100.00", activityGain: "0.00", loanGain: "0.00", raffleGain: "0.00",
      adminCommission: "0.00", raffleFeesDiscounted: "0.00", debtsDiscounted: "0.00", finalAmount: "100.00",
      roleSnapshot: "SOCIO", totalGain: "0.00", totalDiscountsApplied: "0.00", totalPendingPayable: "0.00",
      distributionDetails: { averageMonthlyBalance: "100.00", distributionShares: { loans: "100.00" } } }]
  });
  assert.equal(calls[0].type, "liquidation");
  assert.deepEqual(calls[0].data.distributionConfigSnapshot, distributionConfig);
  assert.deepEqual(calls[0].data.distributionDetails, { averageMonthlyBalance: "100.00", distributionShares: { loans: "100.00" } });
  assert.equal(calls[0].data.calculatedAt.toISOString(), distributionDetails.calculatedAt);
  assert.equal(calls[0].data.calculatedById, "admin-user");
  assert.equal(calls[1].type, "vigencia");
  assert.deepEqual(calls[1].data, { status: "LIQUIDADA", closedAt: null });
  assert.deepEqual(calls[1].where, { id: "v", status: "ABIERTA", closedAt: null });
});

test("solo cierra cuando los valores provisionales coinciden con los saldos actuales", () => {
  const settlement = calculateSettlement(base());
  const records = settlement.items.map((item) => ({
    memberId: item.memberId,
    ...Object.fromEntries([
      "savings", "activityGain", "loanGain", "raffleGain", "adminCommission",
      "raffleFeesDiscounted", "debtsDiscounted", "finalAmount", "totalGain",
      "totalDiscountsApplied", "totalPendingPayable"
    ].map((field) => [field, item[field]]))
  }));
  assert.equal(assertSettlementMatches(records, settlement), true);
  assert.throws(() => assertSettlementMatches(records.slice(1), settlement), /incompleta/);
  const changedConfigRecords = records.map((record) => ({
    ...record,
    distributionConfigSnapshot: { version: 1, concepts: { loans: { method: "HYBRID" } } }
  }));
  assert.throws(() => assertSettlementMatches(changedConfigRecords, settlement), /configuración de distribución cambió/);
  records[0].finalAmount = "99.00";
  assert.throws(() => assertSettlementMatches(records, settlement), /no coincide/);
});

test("reabre solo una liquidación pendiente y elimina el snapshot provisional", async () => {
  const calls = [];
  const tx = {
    vigencia: {
      findFirst: async () => ({ id: "v", status: "LIQUIDADA", closedAt: null }),
      updateMany: async (args) => { calls.push({ type: "update", ...args }); return { count: 1 }; }
    },
    liquidation: {
      count: async () => 2,
      deleteMany: async (args) => { calls.push({ type: "delete", ...args }); }
    }
  };
  const result = await reopenSettlement(tx, "v");
  assert.equal(result.status, "ABIERTA");
  assert.equal(result.recordCount, 2);
  assert.deepEqual(calls.map(({ type }) => type), ["delete", "update"]);
  await assert.rejects(() => reopenSettlement({
    vigencia: { findFirst: async () => ({ id: "v", status: "CERRADA", closedAt: new Date() }) }
  }, "v"), /no es posible reabrir.*cerrada/i);
});

test("reconoce el premio histórico con ganador sin inventar un recaudo o comisión", async () => {
  const data = base();
  const tx = {
    vigencia: { findFirst: async () => ({ id: "v", year: 2026, status: "ABIERTA" }) },
    member: { findMany: async () => data.members },
    saving: { findMany: async () => data.savings },
    activity: { findMany: async () => [] },
    loanPayment: { findMany: async () => [] },
    loan: { findMany: async () => [] },
    debt: { findMany: async () => [] },
    raffleMemberPayment: { findMany: async () => [] },
    raffleProgramDistribution: { findMany: async () => [] },
    raffleMonth: { findMany: async () => [], count: async () => 0 },
    raffle: { findMany: async () => [{ id: "r", winnerId: "b", prize: "15.00", collectedAmount: "0.00", distributions: [] }] },
    liquidation: { count: async () => 0 }
  };
  const result = await loadSettlement(tx, "v");
  assert.equal(result.items[1].raffleGain, "15.00");
  assert.equal(result.items[0].adminCommission, "0.00");
  assert.deepEqual(result.blockers, []);
});

test("no guarda una liquidación con bloqueos", async () => {
  await assert.rejects(() => saveSettlement({}, { blockers: ["Comisión sin socio"] }, "admin"), /Comisión sin socio/);
});
