import test from "node:test";
import assert from "node:assert/strict";
import { calculateRaffleDistribution } from "./raffle-finance.js";
import { assertRaffleCanReopen, findRaffleMatches, raffleNoWinnerRecipients, rafflePaymentTiming, resolveLatePaymentLiquidationDecisions, resolveRaffleSelection } from "./raffle-results.js";

const entries = [
  { memberId: "exact", member: { id: "exact", raffleNumber: "5874", createdAt: "2026-02-01T08:00:00Z" } },
  { memberId: "suffix-a", member: { id: "suffix-a", raffleNumber: "8874", createdAt: "2026-02-01T09:00:00Z" } },
  { memberId: "suffix-b", member: { id: "suffix-b", raffleNumber: "1274", createdAt: "2026-02-01T07:00:00Z" } },
  { memberId: "prefix", member: { id: "prefix", raffleNumber: "5812", createdAt: "2026-02-01T06:00:00Z" } }
];

test("raffle payments on the exact deadline qualify and later payments do not", () => {
  const deadline = "2026-05-28T12:00:00.000Z";
  assert.deepEqual(rafflePaymentTiming(deadline, deadline), { eligible: true, late: false, daysLate: 0 });
  assert.deepEqual(rafflePaymentTiming("2026-05-28T12:00:01.000Z", deadline), { eligible: false, late: true, daysLate: 1 });
  assert.deepEqual(rafflePaymentTiming(null, deadline), { eligible: false, late: false, daysLate: 0 });
});

test("late raffle payments require one annual liquidation decision and preserve it on later draws", () => {
  const latePayments = [{ memberId: "member-1", member: { firstName: "Ana", lastName: "Socio" } }];
  assert.throws(() => resolveLatePaymentLiquidationDecisions(latePayments, new Map()), /Seleccione si Ana Socio/);
  assert.deepEqual(resolveLatePaymentLiquidationDecisions(latePayments, new Map(), { "member-1": false }), [
    { entry: latePayments[0], include: false }
  ]);
  const existing = new Map([["member-1", { metadata: { include: false } }]]);
  assert.deepEqual(resolveLatePaymentLiquidationDecisions(latePayments, existing, {}), []);
  assert.throws(() => resolveLatePaymentLiquidationDecisions(latePayments, existing, { "member-1": true }), { status: 409 });
});

test("late members marked include receive no-winner raffle shares but remain outside winner eligibility", () => {
  const onTime = [{ memberId: "on-time", member: { id: "on-time" } }];
  const late = [
    { memberId: "include", member: { id: "include" } },
    { memberId: "exclude", member: { id: "exclude" } }
  ];
  const decisions = new Map([
    ["include", { metadata: { include: true } }],
    ["exclude", { metadata: { include: false } }]
  ]);

  const noWinnerRecipients = raffleNoWinnerRecipients(onTime, late, decisions);
  assert.deepEqual(noWinnerRecipients.map(({ id }) => id), ["on-time", "include"]);
  assert.deepEqual(findRaffleMatches(onTime, "12", "LAST_2"), []);
  const noWinnerPayout = calculateRaffleDistribution({
    collectedAmount: "100.00", winner: null, members: noWinnerRecipients,
    administrators: [], commissionPercent: 0
  });
  assert.deepEqual(noWinnerPayout.distributions.map(({ memberId, amount }) => [memberId, amount]), [
    ["on-time", "50.00"], ["include", "50.00"]
  ]);
  const winnerPayout = calculateRaffleDistribution({
    collectedAmount: "100.00", winner: { id: "on-time" }, members: noWinnerRecipients,
    administrators: [], commissionPercent: 0
  });
  assert.deepEqual(winnerPayout.distributions.map(({ memberId, type }) => [memberId, type]), [["on-time", "GANADOR"]]);
});

test("raffle matching supports first and last two or three digits", () => {
  assert.deepEqual(findRaffleMatches(entries, "5874", "FIRST_2").map(({ memberId }) => memberId), ["exact", "prefix"]);
  assert.deepEqual(findRaffleMatches(entries, "5874", "LAST_2").map(({ memberId }) => memberId), ["exact", "suffix-a", "suffix-b"]);
  assert.deepEqual(findRaffleMatches(entries, "5874", "FIRST_3").map(({ memberId }) => memberId), ["exact"]);
  assert.deepEqual(findRaffleMatches(entries, "5874", "LAST_3").map(({ memberId }) => memberId), ["exact", "suffix-a"]);
});

test("no matching eligible raffle number yields no winners", () => {
  const matches = findRaffleMatches(entries, "9999", "LAST_2");
  assert.deepEqual(matches, []);
  assert.equal(resolveRaffleSelection(matches, false).rule, "NO_WINNER");
});

test("single-winner choice prioritizes exact digit positions before registration time", () => {
  const matches = findRaffleMatches(entries, "5874", "LAST_2");
  const result = resolveRaffleSelection(matches, false);
  assert.equal(result.winners[0].memberId, "exact");
  assert.equal(result.rule, "MOST_EXACT_THEN_OLDEST");
});

test("registration time breaks exactness ties; identical times require audited manual or random choice", () => {
  const tied = [
    { memberId: "later", member: { id: "later", raffleNumber: "8874", createdAt: "2026-02-01T10:00:00Z" } },
    { memberId: "earlier", member: { id: "earlier", raffleNumber: "1874", createdAt: "2026-02-01T08:00:00Z" } }
  ];
  assert.equal(resolveRaffleSelection(findRaffleMatches(tied, "5874", "LAST_2"), false).winners[0].memberId, "earlier");

  const sameTimestamp = tied.map((entry) => ({
    ...entry, member: { ...entry.member, createdAt: "2026-02-01T08:00:00Z" }
  }));
  const matches = findRaffleMatches(sameTimestamp, "5874", "LAST_2");
  assert.equal(resolveRaffleSelection(matches, false).rule, "TIE_REQUIRES_DECISION");
  assert.equal(resolveRaffleSelection(matches, false, {
    tieBreakMode: "MANUAL", manualWinnerMemberId: "later"
  }).winners[0].memberId, "later");
  assert.equal(resolveRaffleSelection(matches, false, {
    tieBreakMode: "RANDOM", randomIndex: () => 1
  }).winners[0].memberId, "later");
});

test("number assignment date is used instead of unrelated member updates for age-based ties", () => {
  const entriesWithRaffleAssignmentDate = [
    { memberId: "member-old", member: {
      id: "member-old", raffleNumber: "1874",
      createdAt: "2026-01-01T08:00:00Z", raffleNumberRegisteredAt: "2026-02-01T10:00:00Z"
    } },
    { memberId: "number-old", member: {
      id: "number-old", raffleNumber: "8874",
      createdAt: "2026-02-01T08:00:00Z", raffleNumberRegisteredAt: "2026-02-01T07:00:00Z"
    } }
  ];
  const matches = findRaffleMatches(entriesWithRaffleAssignmentDate, "5874", "LAST_2");
  assert.equal(resolveRaffleSelection(matches, false).winners[0].memberId, "number-old");
});

test("multiple-winner setting selects every matching eligible member", () => {
  const matches = findRaffleMatches(entries, "5874", "LAST_2");
  const result = resolveRaffleSelection(matches, true);
  assert.equal(result.rule, "MULTIPLE_WINNERS");
  assert.deepEqual(result.winners.map(({ memberId }) => memberId), ["exact", "suffix-a", "suffix-b"]);
});

test("raffle matching validates comparison methods and numeric input", () => {
  assert.throws(() => findRaffleMatches(entries, "58X4", "LAST_2"), /entre 2 y 20 cifras/);
  assert.throws(() => findRaffleMatches(entries, "5874", "MIDDLE_2"), /método válido/);
  assert.throws(() => findRaffleMatches(entries, "58", "LAST_3"), /suficientes cifras/);
});

test("reopening requires a finalized draw and an open vigencia", () => {
  assert.doesNotThrow(() => assertRaffleCanReopen("ABIERTA", new Date("2026-02-01T10:00:00Z")));
  assert.throws(
    () => assertRaffleCanReopen("CERRADA", new Date()),
    (error) => error.status === 409 && error.message === "No es posible modificar sorteos porque la vigencia se encuentra cerrada."
  );
  assert.throws(() => assertRaffleCanReopen("ABIERTA", null), /ya se encuentra abierto/);
});
