function toSignedCents(value) {
  const amount = Number(value);
  if (
    !/^-?\d{1,12}(?:\.\d{1,2})?$/.test(String(value)) ||
    !Number.isFinite(amount) ||
    !Number.isSafeInteger(Math.round(amount * 100))
  ) {
    throw new RangeError("El valor debe ser un monto válido con máximo dos decimales");
  }
  return Math.round(amount * 100);
}

function toCents(value) {
  const cents = toSignedCents(value);
  if (cents < 0) throw new RangeError("El valor debe ser un monto no negativo válido");
  return cents;
}

function fromCents(cents) {
  return Number((cents / 100).toFixed(2));
}

export function normalizeOptionalActivityCost(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return 0;
  return fromCents(toCents(value));
}

export function calculateParticipantIncome(participantCost, participantCount) {
  if (!Number.isSafeInteger(participantCount) || participantCount < 0) {
    throw new RangeError("La cantidad de participantes debe ser un entero no negativo");
  }
  const total = toCents(participantCost) * participantCount;
  if (!Number.isSafeInteger(total) || total > 99999999999999) {
    throw new RangeError("Los ingresos por participantes exceden el valor permitido");
  }
  return fromCents(total);
}

export function calculateActivityExpenseTotal(expenses) {
  const total = expenses.reduce((sum, expense) => sum + toCents(expense.amount), 0);
  if (!Number.isSafeInteger(total) || total > 99999999999999) {
    throw new RangeError("Los gastos de la actividad exceden el valor permitido");
  }
  return fromCents(total);
}

export function calculateActivityGains({ income, costs, participants }) {
  const profitCents = Math.max(0, toCents(income) - toCents(costs));
  if (!participants.length) return [];
  const shareCents = Math.floor(profitCents / participants.length);
  const remainderCents = profitCents % participants.length;

  return participants.map((participant, index) => ({
    memberId: participant.id,
    gain: fromCents(shareCents + Number(index >= participants.length - remainderCents))
  }));
}

export function calculateActivityParticipantGains(activity, participants, savingsByMember) {
  const totals = calculateActivityTotals(activity, activity.sales || []);
  return calculateActivityGains({
    ...totals,
    participants: participants.map(({ memberId }) => ({
      id: memberId,
      savings: savingsByMember.get(memberId) || 0
    }))
  });
}

export function calculateParticipantBalance(amountDue, payments) {
  const dueCents = toCents(amountDue);
  const paidCents = payments.reduce((total, amount) => total + toCents(amount), 0);
  return {
    amountDue: fromCents(dueCents),
    amountPaid: fromCents(paidCents),
    balance: fromCents(Math.max(0, dueCents - paidCents))
  };
}

export function participantBalanceWithoutPayment(amountDue, payments, paymentId) {
  return calculateParticipantBalance(
    amountDue,
    payments.filter((payment) => payment.id !== paymentId).map((payment) => payment.amount)
  );
}

export function calculateSaleTotals({ quantity, unitCost, unitPrice }) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647) {
    throw new RangeError("La cantidad debe ser un entero positivo válido");
  }
  const cost = toCents(unitCost ?? "0.00") * quantity;
  const price = toCents(unitPrice) * quantity;
  if (!Number.isSafeInteger(cost) || !Number.isSafeInteger(price) || cost > 99999999999999 || price > 99999999999999) {
    throw new RangeError("El total de la venta excede el valor permitido");
  }
  return { cost: fromCents(cost), price: fromCents(price) };
}

export function snapshotSaleProduct(product, quantity, initialPayment, unitPrice = product.unitPrice) {
  const data = { product: product.name, quantity, unitCost: product.unitCost, unitPrice };
  if (toCents(initialPayment) > toCents(calculateSaleTotals(data).price)) {
    throw new RangeError("El abono supera el valor de la venta");
  }
  return data;
}

export function allocateInitialSalePayment(lineAmounts, initialPayment) {
  const amounts = lineAmounts.map(toCents);
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  let remaining = toCents(initialPayment);
  if (!Number.isSafeInteger(total) || remaining > total) {
    throw new RangeError("El abono supera el valor total de la venta");
  }
  return amounts.map((amount) => {
    const allocated = Math.min(amount, remaining);
    remaining -= allocated;
    return fromCents(allocated);
  });
}

export function saleWithBalance(sale) {
  const totals = calculateSaleTotals(sale);
  return {
    ...sale,
    totalCost: totals.cost,
    ...calculateParticipantBalance(totals.price, sale.payments.map((payment) => payment.amount))
  };
}

export function summarizeActivityReceivables(activity) {
  const participantsPending = (activity.participants || []).reduce((total, participant) =>
    total + toCents(calculateParticipantBalance(
      activity.participantCost ?? "0.00",
      (participant.payments || []).map((payment) => payment.amount)
    ).balance), 0);
  const salesPending = (activity.sales || []).reduce((total, sale) =>
    total + toCents(saleWithBalance({ ...sale, payments: sale.payments || [] }).balance), 0);
  const totalPending = participantsPending + salesPending;
  if (!Number.isSafeInteger(totalPending)) throw new RangeError("El total pendiente excede el valor permitido");
  return {
    participantsPending: fromCents(participantsPending),
    salesPending: fromCents(salesPending),
    totalPending: fromCents(totalPending)
  };
}

export function pendingSaleDebts(sales) {
  return sales.flatMap((sale) => {
    const { balance, amountDue, amountPaid } = saleWithBalance(sale);
    return balance > 0 ? [{
      member: sale.member,
      detail: {
        saleId: sale.id, activityId: sale.activityId, name: sale.activity.name,
        product: sale.product, quantity: sale.quantity, amountDue, amountPaid, pending: balance
      }
    }] : [];
  });
}

export function calculateActivityTotals(activity, sales) {
  let income = toCents(activity.income ?? "0.00");
  let costs = toCents(activity.costs ?? "0.00");
  for (const sale of sales) {
    const totals = calculateSaleTotals(sale);
    income += toCents(totals.price);
    costs += toCents(totals.cost);
  }
  if (income > 99999999999999 || costs > 99999999999999) {
    throw new RangeError("Los totales de la actividad exceden el valor permitido");
  }
  return { income: fromCents(income), costs: fromCents(costs) };
}

export function calculateActivityProfit(activity, sales) {
  return summarizeActivityFinancials(activity, sales).gain;
}

export function summarizeActivityFinancials(activity, sales = []) {
  const directIncome = toCents(activity.income ?? "0.00");
  const directCosts = toCents(activity.costs ?? "0.00");
  let salesIncome = 0;
  let salesCosts = 0;
  for (const sale of sales) {
    const totals = calculateSaleTotals(sale);
    salesIncome += toCents(totals.price);
    salesCosts += toCents(totals.cost);
  }
  const totals = calculateActivityTotals(activity, sales);
  const totalIncome = toCents(totals.income);
  const totalCosts = toCents(totals.costs);
  return {
    directIncome: fromCents(directIncome),
    activityGain: fromCents(directIncome - directCosts),
    salesIncome: fromCents(salesIncome),
    salesGain: fromCents(salesIncome - salesCosts),
    totalIncome: fromCents(totalIncome),
    directCosts: fromCents(directCosts),
    salesCosts: fromCents(salesCosts),
    totalCosts: fromCents(totalCosts),
    gain: fromCents(totalIncome - totalCosts)
  };
}

export function latestActivityClosureEvents(events) {
  const latest = new Map();
  for (const event of events) {
    if (!latest.has(event.entityId)) latest.set(event.entityId, event);
  }
  return latest;
}

export function assertActivityCanReopen(vigenciaStatus, latestEvent) {
  if (vigenciaStatus !== "ABIERTA") {
    throw Object.assign(new Error("No se puede reabrir una actividad si la vigencia no está abierta"), { status: 409 });
  }
  if (latestEvent?.action !== "ACTIVITY_CLOSED") {
    throw Object.assign(new Error("La actividad no está cerrada"), { status: 409 });
  }
}

export function inspectActivityClosure(activity) {
  const financialSummary = summarizeActivityFinancials(activity, activity.sales || []);
  const participants = activity.participants || [];
  const pendingParticipants = participants.flatMap((participant) => {
    const balance = calculateParticipantBalance(
      activity.participantCost ?? "0.00",
      (participant.payments || []).map((payment) => payment.amount)
    );
    return balance.balance > 0 ? [{
      memberId: participant.memberId,
      name: [participant.member?.firstName, participant.member?.lastName].filter(Boolean).join(" "),
      balance: balance.balance
    }] : [];
  });
  const pendingSales = (activity.sales || []).flatMap((sale) => {
    const balance = saleWithBalance(sale).balance;
    return balance > 0 ? [{ saleId: sale.id, memberId: sale.memberId, product: sale.product, balance }] : [];
  });
  const distributableGainCents = Math.max(0, toSignedCents(financialSummary.gain));
  const assignedGainCents = participants.reduce((total, participant) => total + toCents(participant.gain ?? "0.00"), 0);
  const gainDifference = fromCents(Math.abs(distributableGainCents - assignedGainCents));
  const blockers = [];
  if (!participants.length) blockers.push("Registre al menos un participante.");
  if (gainDifference > 0) blockers.push("La ganancia asignada a participantes no coincide con la ganancia consolidada.");
  return {
    canClose: blockers.length === 0,
    blockers,
    receivables: summarizeActivityReceivables(activity),
    participantCount: participants.length,
    pendingParticipants,
    pendingSales,
    financialSummary,
    assignedGain: fromCents(assignedGainCents),
    gainDifference
  };
}
