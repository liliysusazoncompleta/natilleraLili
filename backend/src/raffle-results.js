export const raffleComparisonMethods = {
  FIRST_2: { count: 2, position: "FIRST", label: "Primeras 2 cifras" },
  LAST_2: { count: 2, position: "LAST", label: "Últimas 2 cifras" },
  FIRST_3: { count: 3, position: "FIRST", label: "Primeras 3 cifras" },
  LAST_3: { count: 3, position: "LAST", label: "Últimas 3 cifras" }
};

export function assertRaffleVigenciaOpen(status) {
  if (status !== "ABIERTA") {
    const error = new Error("No es posible modificar sorteos porque la vigencia se encuentra cerrada.");
    error.status = 409;
    throw error;
  }
}

export function assertRaffleCanReopen(status, finalizedAt) {
  assertRaffleVigenciaOpen(status);
  if (!finalizedAt) {
    const error = new Error("El sorteo ya se encuentra abierto");
    error.status = 409;
    throw error;
  }
}

export function rafflePaymentTiming(paidAt, deadline) {
  if (!paidAt) return { eligible: false, late: false, daysLate: 0 };
  const paidTime = new Date(paidAt).getTime();
  const deadlineTime = new Date(deadline).getTime();
  if (!Number.isFinite(paidTime) || !Number.isFinite(deadlineTime)) {
    throw new RangeError("La fecha del pago o del sorteo no es válida");
  }
  const late = paidTime > deadlineTime;
  return {
    eligible: !late,
    late,
    daysLate: late ? Math.max(1, Math.ceil((paidTime - deadlineTime) / 86400000)) : 0
  };
}

export function resolveLatePaymentLiquidationDecisions(latePayments, existingDecisions, requestedDecisions = {}) {
  const pending = [];
  for (const entry of latePayments) {
    const existing = existingDecisions.get(entry.memberId);
    if (existing) {
      if (Object.hasOwn(requestedDecisions, entry.memberId) && requestedDecisions[entry.memberId] !== existing.metadata?.include) {
        const error = new Error("La decisión de inclusión en la liquidación ya fue registrada para esta vigencia");
        error.status = 409;
        throw error;
      }
      continue;
    }
    if (typeof requestedDecisions[entry.memberId] !== "boolean") {
      const error = new Error(`Seleccione si ${entry.member.firstName} ${entry.member.lastName} se incluye en la liquidación anual`);
      error.status = 400;
      throw error;
    }
    pending.push({ entry, include: requestedDecisions[entry.memberId] });
  }
  return pending;
}

export function raffleNoWinnerRecipients(eligibleEntries, lateEntries, liquidationDecisions) {
  const recipients = new Map(eligibleEntries.map(({ memberId, member }) => [memberId, member]));
  for (const entry of lateEntries) {
    if (liquidationDecisions.get(entry.memberId)?.metadata?.include === true) {
      recipients.set(entry.memberId, entry.member);
    }
  }
  return [...recipients.values()];
}

function extractDigits(value, method) {
  const definition = raffleComparisonMethods[method];
  if (!definition || typeof value !== "string" || !/^\d+$/.test(value) || value.length < definition.count) return null;
  return definition.position === "FIRST" ? value.slice(0, definition.count) : value.slice(-definition.count);
}

function exactPositionCount(number, winningNumber) {
  const normalized = number.padStart(winningNumber.length, "0").slice(-winningNumber.length);
  return [...winningNumber].reduce((count, digit, index) => count + (digit === normalized[index] ? 1 : 0), 0);
}

function registrationTime(entry) {
  const timestamp = new Date(entry.member.raffleNumberRegisteredAt || entry.member.createdAt || entry.createdAt || 0).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function findRaffleMatches(entries, winningNumber, comparisonMethod) {
  if (!/^\d{2,20}$/.test(winningNumber || "")) {
    throw new RangeError("El número oficial debe contener entre 2 y 20 cifras");
  }
  if (!raffleComparisonMethods[comparisonMethod]) {
    throw new RangeError("Seleccione un método válido de comparación");
  }
  if (winningNumber.length < raffleComparisonMethods[comparisonMethod].count) {
    throw new RangeError("El número oficial no tiene suficientes cifras para el método seleccionado");
  }
  const winningDigits = extractDigits(winningNumber, comparisonMethod);
  return entries
    .filter(({ member }) => extractDigits(member.raffleNumber || "", comparisonMethod) === winningDigits)
    .map((entry) => ({
      ...entry,
      matchingPositions: exactPositionCount(entry.member.raffleNumber, winningNumber)
    }))
    .sort((left, right) =>
      right.matchingPositions - left.matchingPositions ||
      registrationTime(left) - registrationTime(right) ||
      String(left.member.id).localeCompare(String(right.member.id))
    );
}

export function resolveRaffleSelection(matches, allowMultipleWinners, { tieBreakMode, manualWinnerMemberId, selectedWinnerMemberId, randomIndex } = {}) {
  if (allowMultipleWinners) {
    return { winners: matches, rule: "MULTIPLE_WINNERS", tieCandidates: [] };
  }
  if (!matches.length) return { winners: [], rule: "NO_WINNER", tieCandidates: [] };

  const bestMatch = matches[0].matchingPositions;
  const exactnessLeaders = matches.filter(({ matchingPositions }) => matchingPositions === bestMatch);
  const firstRegisteredAt = registrationTime(exactnessLeaders[0]);
  const ageLeaders = exactnessLeaders.filter((entry) => registrationTime(entry) === firstRegisteredAt);
  if (ageLeaders.length === 1) return { winners: ageLeaders, rule: "MOST_EXACT_THEN_OLDEST", tieCandidates: [] };

  if (tieBreakMode === "MANUAL" && manualWinnerMemberId) {
    const winner = ageLeaders.find(({ memberId, member }) => (memberId || member.id) === manualWinnerMemberId);
    if (winner) return { winners: [winner], rule: "MANUAL_TIE_BREAK", tieCandidates: ageLeaders };
  }
  if (tieBreakMode === "RANDOM" && typeof randomIndex === "function") {
    const winner = selectedWinnerMemberId
      ? ageLeaders.find(({ memberId, member }) => (memberId || member.id) === selectedWinnerMemberId)
      : ageLeaders[randomIndex(ageLeaders.length)];
    if (winner) return { winners: [winner], rule: "RANDOM_TIE_BREAK", tieCandidates: ageLeaders };
  }
  return { winners: [], rule: "TIE_REQUIRES_DECISION", tieCandidates: ageLeaders };
}
