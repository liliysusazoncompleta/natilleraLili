export function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function validateLoanTerms({ type, memberId, borrowerName, rate }) {
  if (!["SOCIO", "PARTICULAR"].includes(type)) return "Seleccione si el deudor es socio o particular";
  if (typeof memberId !== "string" || !memberId.trim()) {
    return type === "PARTICULAR" ? "Seleccione el socio que avala el préstamo" : "Seleccione el socio deudor";
  }
  if (type === "PARTICULAR" && (typeof borrowerName !== "string" || !borrowerName.trim())) {
    return "Indique el nombre del deudor particular";
  }
  const raw = typeof rate === "number" ? String(rate) : typeof rate === "string" ? rate.trim() : "";
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(raw) || Number(raw) > 999.99) {
    return "La tasa mensual debe estar entre 0 y 999,99, con máximo dos decimales";
  }
  return null;
}

export function parseInterestStartDays(value) {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,5}$/.test(raw) || Number(raw) < 1 || Number(raw) > 36500) {
    throw Object.assign(new Error("Indique los días para iniciar intereses: entre 1 y 36500"), { status: 400 });
  }
  return Number(raw);
}

export function firstInterestDate(date, days) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + parseInterestStartDays(days));
  return result;
}

export function addMonthsClamped(date, months) {
  const result = new Date(date);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

function monthDifference(start, end) {
  return (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth();
}

export function calculateMonthlyInterest({ balance, rate, anchorAt, lastAccruedAt, now = new Date() }) {
  const anchor = new Date(anchorAt);
  let cursor = new Date(lastAccruedAt);
  const nextPeriod = cursor < anchor ? 0 : Math.max(1, monthDifference(anchor, cursor) + 1);
  let period = nextPeriod;
  let periods = 0;
  while (true) {
    const dueAt = addMonthsClamped(anchor, period);
    if (dueAt > now || dueAt <= cursor) break;
    cursor = dueAt;
    periods += 1;
    period += 1;
  }
  const monthlyInterest = roundMoney(Number(balance) * Number(rate) / 100);
  return {
    periods,
    generated: roundMoney(monthlyInterest * periods),
    lastAccruedAt: cursor
  };
}

export function allocatePayment(amount, balance, pendingInterest) {
  const value = roundMoney(Number(amount));
  const capitalBalance = roundMoney(Number(balance));
  const interestBalance = roundMoney(Number(pendingInterest));
  const interest = Math.min(interestBalance, value);
  const principal = roundMoney(value - interest);
  if (principal > capitalBalance) return null;
  return {
    amount: value,
    interest: roundMoney(interest),
    principal,
    balance: roundMoney(capitalBalance - principal),
    pendingInterest: roundMoney(interestBalance - interest)
  };
}

export function inferPaymentConcept(payment) {
  const interest = roundMoney(Number(payment.interest || 0));
  const principal = roundMoney(Number(payment.principal || 0));
  if (interest > 0 && principal > 0) return "AUTO";
  if (interest > 0) return "INTERES";
  if (principal > 0) return "CAPITAL";
  return "AUTO";
}

export function allocatePaymentByConcept(amount, balance, pendingInterest, concept) {
  if (concept === "AUTO") return allocatePayment(amount, balance, pendingInterest);
  const value = roundMoney(Number(amount));
  const capitalBalance = roundMoney(Number(balance));
  const interestBalance = roundMoney(Number(pendingInterest));
  if (concept === "INTERES") {
    if (value > interestBalance) return null;
    return {
      amount: value,
      interest: value,
      principal: 0,
      balance: capitalBalance,
      pendingInterest: roundMoney(interestBalance - value)
    };
  }
  if (concept === "CAPITAL") {
    if (value > capitalBalance) return null;
    return {
      amount: value,
      interest: 0,
      principal: value,
      balance: roundMoney(capitalBalance - value),
      pendingInterest: interestBalance
    };
  }
  return null;
}

export function recalculateLoanLedger({ principal, rate, date, anchorAt, payments, now = new Date() }) {
  const disbursedAt = new Date(date);
  const firstDueAt = new Date(anchorAt);
  const asOf = new Date(now);
  let balance = roundMoney(Number(principal));
  let pendingInterest = 0;
  let generatedInterest = 0;
  let lastInterestAt = disbursedAt;
  let period = 0;
  let dueAt = addMonthsClamped(firstDueAt, period);
  const activePayments = payments
    .filter((payment) => !payment.annulledAt)
    .sort((left, right) =>
      new Date(left.date) - new Date(right.date) ||
      new Date(left.createdAt) - new Date(right.createdAt) ||
      String(left.id).localeCompare(String(right.id))
    );

  function accrueThrough(cutoff) {
    while (dueAt <= cutoff) {
      const interest = roundMoney(balance * Number(rate) / 100);
      generatedInterest = roundMoney(generatedInterest + interest);
      pendingInterest = roundMoney(pendingInterest + interest);
      lastInterestAt = dueAt;
      period += 1;
      dueAt = addMonthsClamped(firstDueAt, period);
    }
  }

  const ledger = [];
  for (const payment of activePayments) {
    const paidAt = new Date(payment.date);
    const paidDay = Date.UTC(paidAt.getUTCFullYear(), paidAt.getUTCMonth(), paidAt.getUTCDate());
    const disbursedDay = Date.UTC(disbursedAt.getUTCFullYear(), disbursedAt.getUTCMonth(), disbursedAt.getUTCDate());
    const asOfDay = Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate());
    if (!Number.isFinite(paidAt.getTime()) || paidDay < disbursedDay || paidDay > asOfDay) {
      throw Object.assign(new Error("La fecha del pago debe ser válida, posterior al desembolso y no futura"), { status: 400 });
    }
    accrueThrough(paidAt);
    const concept = payment.concept || inferPaymentConcept(payment);
    const allocation = allocatePaymentByConcept(payment.amount, balance, pendingInterest, concept);
    if (!allocation) {
      const description = concept === "INTERES" ? "los intereses vencidos disponibles" : concept === "CAPITAL" ? "el capital pendiente" : "el capital y los intereses vencidos disponibles";
      throw Object.assign(new Error(`El pago del ${paidAt.toISOString().slice(0, 10)} supera ${description}`), { status: 409 });
    }
    ledger.push({
      id: payment.id,
      amount: allocation.amount,
      interest: allocation.interest,
      principal: allocation.principal,
      previousBalance: balance,
      newBalance: allocation.balance
    });
    balance = allocation.balance;
    pendingInterest = allocation.pendingInterest;
  }

  accrueThrough(asOf);
  return {
    balance,
    pendingInterest,
    generatedInterest,
    lastInterestAt,
    status: balance === 0 && pendingInterest === 0 ? "FINALIZADO" : "ACTIVO",
    payments: ledger
  };
}
