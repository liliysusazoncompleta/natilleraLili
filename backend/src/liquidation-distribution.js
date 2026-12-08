export const distributionMethods = Object.freeze([
  "PROPORTIONAL_SAVINGS",
  "EQUAL_PARTS",
  "NO_DISTRIBUTION",
  "AVERAGE_MONTHLY_BALANCE",
  "MIXED",
  "PERMANENCE_POINTS",
  "TIME_WEIGHTED_SAVINGS",
  "HYBRID",
  "RECORDED_DISTRIBUTIONS"
]);

export const defaultLiquidationConfig = Object.freeze({
  version: 1,
  concepts: {
    savings: { method: "NO_DISTRIBUTION" },
    loans: { method: "PROPORTIONAL_SAVINGS" },
    raffles: { method: "RECORDED_DISTRIBUTIONS" },
    activities: { method: "PROPORTIONAL_SAVINGS" }
  }
});

function percentage(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100 || Math.round(parsed * 100) !== parsed * 100) {
    throw new RangeError(`${label} debe estar entre 0 y 100, con máximo dos decimales`);
  }
  return Math.round(parsed * 100);
}

function validatePercentTotal(values, label) {
  if (values.reduce((total, value) => total + value, 0) !== 10000) {
    throw new RangeError(`Los porcentajes de ${label} deben sumar exactamente 100`);
  }
}

function normalizeConcept(concept, config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new RangeError(`La configuración de ${concept} no es válida`);
  }
  const { method } = config;
  if (!distributionMethods.includes(method)) throw new RangeError(`Método de liquidación no válido para ${concept}`);
  if (method === "RECORDED_DISTRIBUTIONS" && concept !== "raffles") {
    throw new RangeError("El método de distribuciones registradas solo aplica a rifas");
  }

  if (method === "MIXED") {
    const solidarity = percentage(config.solidarityPercent, "El porcentaje solidario");
    const proportional = percentage(config.proportionalPercent, "El porcentaje proporcional");
    validatePercentTotal([solidarity, proportional], concept);
    return { method, solidarityPercent: solidarity / 100, proportionalPercent: proportional / 100 };
  }

  if (method === "HYBRID") {
    const savings = percentage(config.savingsPercent, "El porcentaje según ahorro");
    const compliance = percentage(config.compliancePercent, "El porcentaje según cumplimiento");
    validatePercentTotal([savings, compliance], concept);
    return { method, savingsPercent: savings / 100, compliancePercent: compliance / 100 };
  }

  if (method === "PERMANENCE_POINTS") {
    const weights = config.weights || {};
    const seniority = percentage(weights.seniority, "La ponderación de antigüedad");
    const contributions = percentage(weights.contributions, "La ponderación de aportes");
    const participation = percentage(weights.participation, "La ponderación de participación");
    validatePercentTotal([seniority, contributions, participation], concept);
    return { method, weights: { seniority: seniority / 100, contributions: contributions / 100, participation: participation / 100 } };
  }

  return { method };
}

export function normalizeLiquidationConfig(value) {
  if (value == null) return structuredClone(defaultLiquidationConfig);
  if (typeof value !== "object" || Array.isArray(value)) throw new RangeError("La configuración de liquidación no es válida");
  if (value.version !== undefined && value.version !== 1) throw new RangeError("La versión de configuración de liquidación no es compatible");
  const inputConcepts = value.concepts || {};
  if (typeof inputConcepts !== "object" || Array.isArray(inputConcepts)) throw new RangeError("Los conceptos de liquidación no son válidos");
  const concepts = {};
  for (const [concept, defaults] of Object.entries(defaultLiquidationConfig.concepts)) {
    concepts[concept] = normalizeConcept(concept, inputConcepts[concept] || defaults);
  }
  for (const [concept, config] of Object.entries(inputConcepts)) {
    if (Object.hasOwn(concepts, concept)) continue;
    concepts[concept] = normalizeConcept(concept, config);
  }
  return { version: 1, concepts };
}

const dayMilliseconds = 24 * 60 * 60 * 1000;

function utcDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function amountInCents(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw new RangeError("El valor de ahorro no es válido para calcular la distribución");
  return BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0"));
}

function ratioPoints(numerator, denominator) {
  if (!denominator) return 10_000;
  return Math.max(0, Math.min(10_000, Math.round((numerator / denominator) * 10_000)));
}

export function calculateDistributionMetrics({ members, savings, activities, vigencia, asOf = new Date() }) {
  const memberCount = members.length;
  const zeros = () => Array(memberCount).fill(0);
  const zeroWeights = () => Array(memberCount).fill(0n);
  const start = utcDay(vigencia?.startDate);
  const lastPayment = utcDay(vigencia?.lastPaymentDate);
  const today = utcDay(asOf);
  if (start === null || lastPayment === null || today === null || lastPayment < start) {
    return {
      averageMonthlyBalance: zeros(), timeWeightedSavings: zeroWeights(),
      seniorityPoints: zeros(), contributionPoints: zeros(), compliancePoints: zeros(),
      participationPoints: zeros()
    };
  }
  const end = Math.min(lastPayment, today);
  if (end < start) {
    return {
      averageMonthlyBalance: zeros(), timeWeightedSavings: zeroWeights(),
      seniorityPoints: zeros(), contributionPoints: zeros(), compliancePoints: zeros(),
      participationPoints: zeros()
    };
  }

  const indexByMember = new Map(members.map((member, index) => [member.id, index]));
  const dayCount = Math.floor((end - start) / dayMilliseconds) + 1;
  const frequency = Number(vigencia.collectionFrequencyDays) > 0 ? Number(vigencia.collectionFrequencyDays) : 30;
  const periodCount = Math.ceil(dayCount / frequency);
  const events = members.map(() => []);
  const timeWeightedSavings = zeroWeights();
  for (const saving of savings) {
    const index = indexByMember.get(saving.memberId);
    if (index === undefined) continue;
    const amount = amountInCents(saving.amount);
    const savedDay = utcDay(saving.date) ?? end;
    if (savedDay > end) continue;
    events[index].push({ day: Math.max(savedDay, start), amount });
    const remainingDays = Math.floor((end - Math.max(savedDay, start)) / dayMilliseconds) + 1;
    timeWeightedSavings[index] += amount * BigInt(remainingDays);
  }

  const averageMonthlyBalance = members.map((_, index) => {
    const memberEvents = events[index].sort((a, b) => a.day - b.day);
    let eventIndex = 0;
    let balance = 0n;
    let dailyBalanceTotal = 0n;
    for (let dayIndex = 0; dayIndex < dayCount; dayIndex += 1) {
      const currentDay = start + dayIndex * dayMilliseconds;
      while (eventIndex < memberEvents.length && memberEvents[eventIndex].day <= currentDay) {
        balance += memberEvents[eventIndex].amount;
        eventIndex += 1;
      }
      dailyBalanceTotal += balance;
    }
    return Number((dailyBalanceTotal + BigInt(Math.floor(dayCount / 2))) / BigInt(dayCount));
  });

  const seniorityPoints = members.map((member) => {
    const joined = utcDay(member.joinedAt) ?? start;
    const activeStart = Math.max(start, joined);
    const activeDays = Math.max(0, Math.floor((end - activeStart) / dayMilliseconds) + 1);
    return ratioPoints(activeDays, dayCount);
  });

  const paidPeriods = members.map(() => new Set());
  for (const saving of savings) {
    const index = indexByMember.get(saving.memberId);
    if (index === undefined) continue;
    const savedDay = utcDay(saving.date) ?? end;
    if (savedDay < start || savedDay > end) continue;
    paidPeriods[index].add(Math.floor((savedDay - start) / dayMilliseconds / frequency));
  }
  const contributionPoints = members.map((member, index) => {
    const joined = utcDay(member.joinedAt) ?? start;
    const firstEligiblePeriod = Math.max(0, Math.floor((joined - start) / dayMilliseconds / frequency));
    const expectedPeriods = Math.max(0, periodCount - firstEligiblePeriod);
    const completedPeriods = [...paidPeriods[index]].filter((period) => period >= firstEligiblePeriod).length;
    return ratioPoints(completedPeriods, expectedPeriods);
  });

  const participationPoints = members.map((member, index) => {
    const joined = utcDay(member.joinedAt) ?? start;
    const eligibleActivities = activities.filter((activity) => {
      const activityDay = utcDay(activity.date);
      return activityDay !== null && activityDay >= Math.max(start, joined) && activityDay <= end;
    });
    if (!eligibleActivities.length) return 10_000;
    const attended = eligibleActivities.filter((activity) =>
      (activity.participants || []).some((participant) => participant.memberId === member.id)
    ).length;
    return ratioPoints(attended, eligibleActivities.length);
  });

  return {
    averageMonthlyBalance,
    timeWeightedSavings,
    seniorityPoints,
    contributionPoints,
    compliancePoints: contributionPoints,
    participationPoints
  };
}

function splitCents(total, weights) {
  if (!weights.length) {
    if (total) throw new RangeError("No hay socios elegibles para distribuir las ganancias");
    return [];
  }
  let normalized = weights.map((weight) => BigInt(weight));
  if (normalized.some((weight) => weight < 0n)) throw new RangeError("No se permiten ponderaciones negativas");
  if (normalized.every((weight) => weight === 0n)) normalized = normalized.map(() => 1n);
  const denominator = normalized.reduce((sum, weight) => sum + weight, 0n);
  const parts = normalized.map((weight, index) => {
    const numerator = BigInt(total) * weight;
    return { index, amount: numerator / denominator, remainder: numerator % denominator };
  });
  let centsLeft = BigInt(total) - parts.reduce((sum, part) => sum + part.amount, 0n);
  for (const part of [...parts].sort((a, b) => a.remainder === b.remainder
    ? a.index - b.index
    : a.remainder > b.remainder ? -1 : 1)) {
    if (!centsLeft) break;
    part.amount += 1n;
    centsLeft -= 1n;
  }
  return parts.sort((a, b) => a.index - b.index).map((part) => Number(part.amount));
}

function allocate(total, weights, eligibleIndices, memberCount) {
  const eligibleWeights = eligibleIndices.map((index) => weights[index] ?? 0);
  const eligibleAmounts = splitCents(total, eligibleWeights);
  const amounts = Array(memberCount).fill(0);
  eligibleIndices.forEach((index, position) => { amounts[index] = eligibleAmounts[position]; });
  return amounts;
}

function combine(left, right) {
  return left.map((amount, index) => amount + right[index]);
}

function basisPoints(value) {
  return Math.round(Number(value) * 100);
}

export function calculateConceptShares(total, config, metrics, eligibleIndices) {
  const memberCount = metrics.savings.length;
  const empty = () => Array(memberCount).fill(0);
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError("El total a distribuir debe ser un monto no negativo en centavos");
  if (!config || !eligibleIndices.length) {
    if (total) throw new RangeError("No hay socios elegibles para distribuir las ganancias");
    return empty();
  }
  if (config.method === "RECORDED_DISTRIBUTIONS") throw new RangeError("Las distribuciones de rifas ya cerradas no se recalculan");
  if (config.method === "NO_DISTRIBUTION") return empty();
  if (config.method === "EQUAL_PARTS") return allocate(total, Array(memberCount).fill(1), eligibleIndices, memberCount);

  const savings = metrics.savings;
  if (config.method === "PROPORTIONAL_SAVINGS") return allocate(total, savings, eligibleIndices, memberCount);
  if (config.method === "AVERAGE_MONTHLY_BALANCE") {
    return allocate(total, metrics.averageMonthlyBalance, eligibleIndices, memberCount);
  }
  if (config.method === "TIME_WEIGHTED_SAVINGS") {
    return allocate(total, metrics.timeWeightedSavings, eligibleIndices, memberCount);
  }
  if (config.method === "PERMANENCE_POINTS") {
    const weights = config.weights;
    const points = metrics.seniorityPoints.map((seniority, index) => Math.round((
      seniority * basisPoints(weights.seniority) +
      metrics.contributionPoints[index] * basisPoints(weights.contributions) +
      metrics.participationPoints[index] * basisPoints(weights.participation)
    ) / 10_000));
    return allocate(total, points, eligibleIndices, memberCount);
  }

  if (config.method === "MIXED" || config.method === "HYBRID") {
    const firstPercent = config.method === "MIXED" ? config.solidarityPercent : config.savingsPercent;
    const secondPercent = config.method === "MIXED" ? config.proportionalPercent : config.compliancePercent;
    const [firstTotal, secondTotal] = splitCents(total, [basisPoints(firstPercent), basisPoints(secondPercent)]);
    const firstWeights = config.method === "MIXED" ? Array(memberCount).fill(1) : savings;
    const secondWeights = config.method === "MIXED" ? savings : metrics.compliancePoints;
    return combine(
      allocate(firstTotal, firstWeights, eligibleIndices, memberCount),
      allocate(secondTotal, secondWeights, eligibleIndices, memberCount)
    );
  }

  throw new RangeError("Método de liquidación no soportado");
}