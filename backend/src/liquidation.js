import { createHash } from "node:crypto";
import { allocateRaffleFeeDiscount } from "./raffle-finance.js";
import { calculateActivityParticipantGains, calculateActivityProfit, summarizeActivityFinancials } from "./activity-finance.js";
import {
  calculateConceptShares,
  calculateDistributionMetrics,
  normalizeLiquidationConfig
} from "./liquidation-distribution.js";

const conflict = (message) => Object.assign(new Error(message), { status: 409 });

function signedCents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw conflict("Hay un valor monetario inválido; revise los registros antes de liquidar.");
  const magnitude = BigInt(match[2]) * 100n + BigInt((match[3] || "").padEnd(2, "0"));
  const result = match[1] === "-" ? -magnitude : magnitude;
  if (magnitude > BigInt(Number.MAX_SAFE_INTEGER)) throw conflict("El valor excede el límite de cálculo seguro.");
  return Number(result);
}

function cents(value) {
  const result = signedCents(value);
  if (result < 0) throw conflict("Hay un valor monetario inválido; revise los registros antes de liquidar.");
  return result;
}

function sum(values) {
  const total = values.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(total)) throw conflict("El total excede el límite de cálculo seguro.");
  return total;
}

const money = (value) => (value / 100).toFixed(2);
const participationPercent = (amount, total) => total ? (amount * 10000 / total / 100).toFixed(2) : "0.00";

export function recalculateActivityParticipantGains(members, savings, activities) {
  const activeMemberIds = new Set(members.map((member) => member.id));
  const savingsByMember = new Map();
  for (const saving of savings) {
    savingsByMember.set(saving.memberId, sum([savingsByMember.get(saving.memberId) || 0, cents(saving.amount)]));
  }

  return activities.map((activity) => {
    const participants = activity.participants || [];
    const gains = calculateActivityParticipantGains(activity, participants, savingsByMember);
    const gainsByMember = new Map(gains.map((entry) => [entry.memberId, cents(entry.gain)]));
    const activeGain = sum(gains
      .filter((entry) => activeMemberIds.has(entry.memberId))
      .map((entry) => cents(entry.gain)));
    const actualProfit = Math.max(0, signedCents(calculateActivityProfit(activity, activity.sales || [])));
    const unallocatedActivityProfit = Math.max(0, actualProfit - activeGain);
    return {
      ...activity,
      participants: participants.map((participant) => activeMemberIds.has(participant.memberId)
        ? { ...participant, gain: money(gainsByMember.get(participant.memberId) || 0) }
        : participant),
      unallocatedActivityProfit: money(unallocatedActivityProfit)
    };
  });
}

function formatNoteAmount(value) {
  const [whole, fraction = "00"] = String(value).split(".");
  return `${new Intl.NumberFormat("es-CO").format(BigInt(whole))},${fraction.padEnd(2, "0").slice(0, 2)}`;
}

function commissionFor(amount, percent) {
  const rate = Math.round(Number(percent) * 100);
  if (!Number.isSafeInteger(rate) || rate < 0 || rate > 10000) throw conflict("Hay un porcentaje de comisión inválido en la vigencia.");
  return Number((BigInt(amount) * BigInt(rate) + 5000n) / 10000n);
}

function commissionNote(details) {
  const raffleRates = details.raffle.rates.length
    ? details.raffle.rates.map(({ percent, base, commission }) => `${percent}% sobre ${formatNoteAmount(base)} (${formatNoteAmount(commission)})`).join(", ")
    : `${details.raffle.percent}% (sin sorteos mensuales cerrados)`;
  return [
    `Actividades: ${details.activity.percent}% sobre ingresos brutos de actividades y ventas (${formatNoteAmount(details.activity.base)}); calculada ${formatNoteAmount(details.activity.calculated)}, aplicada ${formatNoteAmount(details.activity.applied)}.`,
    `Préstamos: ${details.loan.percent}% sobre intereses generados y disponibles al cierre (${formatNoteAmount(details.loan.base)}); calculada ${formatNoteAmount(details.loan.calculated)}, aplicada ${formatNoteAmount(details.loan.applied)}.`,
    `Rifas: porcentaje aplicado en cada sorteo cerrado (${raffleRates}); comisiones registradas ${formatNoteAmount(details.raffle.applied)}.`
  ].join(" ");
}

function split(total, weights) {
  const denominator = weights.reduce((n, weight) => n + BigInt(weight), 0n);
  if (!denominator) return weights.map(() => 0);
  const parts = weights.map((weight, index) => {
    const numerator = BigInt(total) * BigInt(weight);
    return { index, value: Number(numerator / denominator), remainder: numerator % denominator };
  });
  let rest = total - sum(parts.map((part) => part.value));
  for (const part of [...parts].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)) {
    if (!rest) break;
    part.value += 1;
    rest -= 1;
  }
  return parts.map((part) => part.value);
}

function computePayment(loans, available) {
  let left = available;
  return loans.map((loan) => {
    const interest = Math.min(cents(loan.pendingInterest), left);
    left -= interest;
    const principal = Math.min(cents(loan.balance), left);
    left -= principal;
    return { id: loan.id, interest, principal };
  });
}

function allocateObligationPayments(obligations, available) {
  let left = available;
  const payments = [];
  for (const obligation of obligations) {
    if (obligation.allowPartial === false && obligation.pending > left) break;
    const amount = Math.min(obligation.pending, left);
    if (amount > 0) payments.push({ ...obligation, amount });
    left -= amount;
    if (!left) break;
  }
  return { payments, total: available - left };
}

export function calculateSettlement({
  members, savings, activities, payments, loans, fees, distributions, otherDebts = [],
  allVigenciaLoans = loans,
  rates = { activityCommissionPercent: 3, loanCommissionPercent: 3, raffleCommissionPercent: 3 },
  distributionConfig, vigencia, calculatedAt = new Date(), excludedMemberIds = new Set()
}) {
  if (!members.length) throw conflict("La vigencia no tiene socios activos para liquidar.");
  const liquidationConfig = normalizeLiquidationConfig(distributionConfig);
  const warnings = [];
  const byId = new Map(members.map((member, index) => [member.id, index]));
  const byUser = new Map(members.filter((member) => member.userId).map((member) => [member.userId, byId.get(member.id)]));
  const memberSavings = members.map(() => 0);
  for (const saving of savings) {
    const index = byId.get(saving.memberId);
    if (index === undefined && cents(saving.amount)) warnings.push(`Hay ahorros del socio ${saving.memberId} que no está activo en esta vigencia.`);
    if (index !== undefined) memberSavings[index] = sum([memberSavings[index], cents(saving.amount)]);
  }
  const liquidationSavings = members.map((member, index) => excludedMemberIds.has(member.id) ? 0 : memberSavings[index]);
  const distributionMetrics = calculateDistributionMetrics({ members, savings, activities, vigencia, asOf: calculatedAt });
  distributionMetrics.savings = liquidationSavings;
  const activityGross = members.map(() => 0);
  const activityDebt = members.map(() => 0);
  const salesDebt = members.map(() => 0);
  const activityDebtDetails = members.map(() => []);
  const salesDebtDetails = members.map(() => []);
  const otherDebtDetails = members.map(() => []);
  const otherDebtTotals = members.map(() => 0);
  for (const fee of fees) {
    if (!byId.has(fee.memberId) && Math.max(0, cents(fee.amount) - cents(fee.discountedAmount)) > 0) {
      warnings.push(`La cuota de rifa ${fee.id} no tiene un socio activo asociado para liquidación.`);
    }
  }
  for (const debt of otherDebts) {
    const index = byId.get(debt.memberId);
    const amount = cents(debt.amount);
    if (index === undefined && amount) {
      warnings.push(`La deuda ${debt.id} no tiene un socio activo asociado para liquidación.`);
    } else if (index !== undefined && debt.status === "PENDIENTE" && !debt.deletedAt && amount > 0) {
      otherDebtTotals[index] = sum([otherDebtTotals[index], amount]);
      otherDebtDetails[index].push({ debtId: debt.id, memberId: debt.memberId, pending: amount, allowPartial: false });
    }
  }
  for (const activity of activities) for (const participant of activity.participants) {
    const index = byId.get(participant.memberId);
    const gain = cents(participant.gain);
    const paid = sum(participant.payments.map((payment) => cents(payment.amount)));
    const pending = Math.max(0, cents(activity.participantCost) - paid);
    if (index === undefined && (gain || pending)) warnings.push(`La actividad "${activity.name}" tiene obligaciones o ganancias asignadas a un socio no activo en esta vigencia.`);
    if (index !== undefined) {
      activityGross[index] = sum([activityGross[index], gain]);
      activityDebt[index] = sum([activityDebt[index], pending]);
      if (pending) activityDebtDetails[index].push({ activityId: activity.id, memberId: participant.memberId, pending });
    }
  }
  for (const activity of activities) {
    if (cents(activity.unallocatedActivityProfit || "0.00") > 0) {
      warnings.push(`La actividad "${activity.name}" tiene ganancias por ${money(cents(activity.unallocatedActivityProfit))} sin ganancias asignadas a socios activos.`);
    }
  }
  for (const activity of activities) for (const sale of activity.sales) {
    const index = byId.get(sale.memberId);
    const due = cents(sale.unitPrice) * sale.quantity;
    if (!Number.isSafeInteger(due)) throw conflict("El valor de una venta excede el límite de cálculo seguro.");
    const paid = sum(sale.payments.map((payment) => cents(payment.amount)));
    const pending = Math.max(0, due - paid);
    if (index === undefined) {
      if (pending) warnings.push(`La venta ${sale.id} tiene un saldo pendiente sin socio activo asociado.`);
      continue;
    }
    salesDebt[index] = sum([salesDebt[index], pending]);
    if (pending) salesDebtDetails[index].push({ saleId: sale.id, memberId: sale.memberId, pending });
  }
  const raffleGains = members.map(() => 0);
  const raffleAdmin = members.map(() => 0);
  for (const distribution of distributions) {
    const index = distribution.type === "ADMINISTRADOR" ? byUser.get(distribution.userId) : byId.get(distribution.memberId);
    const amount = cents(distribution.amount);
    if (index === undefined && amount) {
      warnings.push(`La distribución de rifa ${distribution.id} (${money(amount)}) no tiene un socio activo asociado al destinatario.`);
    } else if (index !== undefined) {
      const target = distribution.type === "ADMINISTRADOR" ? raffleAdmin : raffleGains;
      target[index] = sum([target[index], amount]);
    }
  }
  const activityTotal = sum(activityGross);
  const excludedActivityGain = sum(activityGross.flatMap((gain, index) => excludedMemberIds.has(members[index].id) ? [gain] : []));
  const eligibleActivityTotal = activityTotal - excludedActivityGain;
  const totalRaffleDistribution = sum([...raffleGains, ...raffleAdmin]);
  const activityFinancials = activities.map((activity) => summarizeActivityFinancials(activity, activity.sales || []));
  const activityIncome = sum(activityFinancials.map((summary) => cents(summary.totalIncome)));
  const activityCosts = sum(activityFinancials.map((summary) => cents(summary.totalCosts)));
  const activityProfit = sum(activityFinancials.map((summary) => signedCents(summary.gain)));
  const distributableActivityProfit = sum(activityFinancials.map((summary) => Math.max(0, signedCents(summary.gain))));
  const collectedInterest = sum(payments.map((payment) => cents(payment.interest)));
  const currentVigenciaId = members[0].vigenciaId;
  const currentLoans = loans.filter((loan) => !loan.vigenciaId || loan.vigenciaId === currentVigenciaId);
  const hasGeneratedInterest = currentLoans.some((loan) => loan.generatedInterest !== undefined && loan.generatedInterest !== null);
  const generatedInterest = hasGeneratedInterest
    ? sum(currentLoans.map((loan) => cents(loan.generatedInterest ?? "0.00")))
    : Math.max(collectedInterest, sum(currentLoans.map((loan) => cents(loan.pendingInterest))));
  const activityRate = rates.activityCommissionPercent ?? 3;
  const loanRate = rates.loanCommissionPercent ?? 3;
  const raffleRate = rates.raffleCommissionPercent ?? 3;
  const activityCommission = commissionFor(activityIncome, activityRate);
  const adminWeights = members.map((member) => member.role === "ADMINISTRADOR" && !excludedMemberIds.has(member.id) ? 1 : 0);
  const feeTotals = members.map((member) => sum(fees.filter((fee) => fee.memberId === member.id).map((fee) => Math.max(0, cents(fee.amount) - cents(fee.discountedAmount)))));
  const memberLoans = members.map((member) => loans.filter((loan) => loan.memberId === member.id));
  for (const loan of loans) {
    if (!loan.memberId && sum([cents(loan.balance), cents(loan.pendingInterest)]) > 0) {
      warnings.push(`El préstamo ${loan.id} tiene saldo pendiente sin un socio asociado para liquidación.`);
    }
  }
  for (const loan of memberLoans.flat()) {
    if (loan.vigenciaId && loan.vigenciaId !== members[0].vigenciaId) {
      warnings.push(`El préstamo ${loan.id} pertenece a otra vigencia. Registre su pago por separado antes de liquidar para evitar repartir sus intereses dos veces.`);
    }
  }
  const loanTotals = memberLoans.map((items) => sum(items.flatMap((loan) => [cents(loan.balance), cents(loan.pendingInterest)])));
  let extraInterest = 0;
  let state;
  const seen = new Set();
  for (let iteration = 0; iteration < 10000; iteration += 1) {
    if (seen.has(extraInterest)) throw conflict("El reparto de intereses descontados no converge a centavos; revise las deudas antes de liquidar.");
    seen.add(extraInterest);
    const interestTotal = sum([collectedInterest, extraInterest]);
    const profit = sum([activityProfit, interestTotal]);
    const payableActivityCommission = Math.min(activityCommission, eligibleActivityTotal);
    const loanCommissionBase = Math.min(generatedInterest, interestTotal);
    const loanCommission = commissionFor(loanCommissionBase, loanRate);
    const payableLoanCommission = loanCommission;
    if (activityCommission > eligibleActivityTotal) warnings.push(`La comisión de actividades calculada (${money(activityCommission)}) supera la ganancia disponible para socios incluidos (${money(eligibleActivityTotal)}); ajuste la configuración antes de liquidar.`);
    if (loanCommission > interestTotal) warnings.push(`La comisión de préstamos calculada (${money(loanCommission)}) supera los intereses disponibles (${money(interestTotal)}); registre los intereses pendientes antes de liquidar.`);
    const annualCommission = sum([payableActivityCommission, payableLoanCommission]);
    if (annualCommission && !adminWeights.some(Boolean)) warnings.push("No hay socio administrador activo para recibir la comisión anual.");
    const loanMethod = liquidationConfig.concepts.loans.method;
    const loanNeedsSavings = ["PROPORTIONAL_SAVINGS", "AVERAGE_MONTHLY_BALANCE", "TIME_WEIGHTED_SAVINGS"].includes(loanMethod)
      || (loanMethod === "MIXED" && liquidationConfig.concepts.loans.proportionalPercent > 0)
      || (loanMethod === "HYBRID" && liquidationConfig.concepts.loans.savingsPercent > 0);
    if (interestTotal - payableLoanCommission > 0 && loanNeedsSavings && !memberSavings.some(Boolean)) warnings.push("No hay ahorros para repartir los intereses cobrados con el método seleccionado.");
    const activityPool = eligibleActivityTotal - payableActivityCommission;
    const loanPool = interestTotal - payableLoanCommission;
    const activityMethod = liquidationConfig.concepts.activities.method;
    const activityParticipantIds = new Set(activities.flatMap((activity) =>
      (activity.participants || []).map((participant) => participant.memberId)
    ));
    const activeActivityParticipantIndices = members.flatMap((member, index) =>
      activityParticipantIds.has(member.id) && !excludedMemberIds.has(member.id) ? [index] : []
    );
    const activityShares = activityMethod === "NO_DISTRIBUTION"
      ? calculateConceptShares(
        activityPool,
        { method: "PROPORTIONAL_SAVINGS" },
        { savings: activityGross },
        activityGross.flatMap((gain, index) => gain > 0 ? [index] : [])
      )
      : calculateConceptShares(
        activityPool,
        liquidationConfig.concepts.activities,
        distributionMetrics,
        activityMethod === "EQUAL_PARTS"
          ? activeActivityParticipantIndices
          : activityGross.flatMap((gain, index) => gain > 0 && !excludedMemberIds.has(members[index].id) ? [index] : [])
      );
    const loanShares = loanMethod === "NO_DISTRIBUTION"
      ? split(loanPool, memberSavings)
      : calculateConceptShares(
        loanPool,
        liquidationConfig.concepts.loans,
        distributionMetrics,
        members.flatMap((member, index) => excludedMemberIds.has(member.id) ? [] : [index])
      );
    const commissions = split(annualCommission, adminWeights);
    const activityCommissions = split(payableActivityCommission, adminWeights);
    const loanCommissions = split(payableLoanCommission, adminWeights);
    const planned = members.map((member, index) => {
      const liquidationIncluded = !excludedMemberIds.has(member.id);
      const raffleMemberGain = liquidationIncluded ? raffleGains[index] : 0;
      const raffleAdminGain = liquidationIncluded ? raffleAdmin[index] : 0;
      const gains = sum([activityShares[index], loanShares[index], raffleMemberGain, raffleAdminGain, commissions[index]]);
      const available = sum([liquidationSavings[index], gains]);
      const feeDiscount = Math.min(feeTotals[index], available);
      const loanDiscount = Math.min(loanTotals[index], available - feeDiscount);
      const activityPayments = allocateObligationPayments(activityDebtDetails[index], available - feeDiscount - loanDiscount);
      const salesPayments = allocateObligationPayments(
        salesDebtDetails[index], available - feeDiscount - loanDiscount - activityPayments.total
      );
      const otherDebtPayments = allocateObligationPayments(
        otherDebtDetails[index],
        available - feeDiscount - loanDiscount - activityPayments.total - salesPayments.total
      );
      const activityDiscount = activityPayments.total;
      const salesDiscount = salesPayments.total;
      const otherDebtDiscount = otherDebtPayments.total;
      const debtsDiscounted = sum([feeDiscount, loanDiscount, activityDiscount, salesDiscount, otherDebtDiscount]);
      const outstandingActivity = activityDebt[index] - activityDiscount;
      const outstandingSales = salesDebt[index] - salesDiscount;
      const outstandingRaffle = feeTotals[index] - feeDiscount;
      const outstandingLoan = loanTotals[index] - loanDiscount;
      const outstandingOther = otherDebtTotals[index] - otherDebtDiscount;
      const totalGain = gains;
      const totalPendingPayable = sum([outstandingRaffle, outstandingLoan, outstandingActivity, outstandingSales, outstandingOther]);
      return {
        memberId: member.id, member: { firstName: member.firstName, lastName: member.lastName, document: member.document },
        roleSnapshot: member.role, liquidationIncluded,
        savings: money(liquidationSavings[index]), activityGain: money(activityShares[index]),
        loanGain: money(loanShares[index]), raffleGain: money(raffleMemberGain),
        averageMonthlyBalance: money(distributionMetrics.averageMonthlyBalance[index]),
        seniorityPoints: (distributionMetrics.seniorityPoints[index] / 100).toFixed(2),
        contributionPoints: (distributionMetrics.contributionPoints[index] / 100).toFixed(2),
        participationPoints: (distributionMetrics.participationPoints[index] / 100).toFixed(2),
        distributionShares: {
          savings: "0.00",
          loans: participationPercent(loanShares[index], loanPool),
          activities: participationPercent(activityShares[index], activityPool),
          raffles: participationPercent(sum([raffleMemberGain, raffleAdminGain]), totalRaffleDistribution)
        },
        savingsParticipationPercent: "0.00",
        loanParticipationPercent: participationPercent(loanShares[index], loanPool),
        activityParticipationPercent: participationPercent(activityShares[index], activityPool),
        raffleParticipationPercent: participationPercent(sum([raffleMemberGain, raffleAdminGain]), totalRaffleDistribution),
        distributionDetails: {
          liquidationIncluded,
          averageMonthlyBalance: money(distributionMetrics.averageMonthlyBalance[index]),
          timeWeightedSavings: distributionMetrics.timeWeightedSavings[index].toString(),
          seniorityPoints: distributionMetrics.seniorityPoints[index],
          contributionPoints: distributionMetrics.contributionPoints[index],
          participationPoints: distributionMetrics.participationPoints[index],
          distributionShares: {
            savings: "0.00",
            loans: participationPercent(loanShares[index], loanPool),
            activities: participationPercent(activityShares[index], activityPool),
            raffles: participationPercent(sum([raffleMemberGain, raffleAdminGain]), totalRaffleDistribution)
          }
        },
        adminCommission: money(sum([raffleAdminGain, commissions[index]])),
        raffleCommission: money(raffleAdminGain), annualCommission: money(commissions[index]),
        activityCommission: money(activityCommissions[index]),
        loanCommission: money(loanCommissions[index]),
        raffleFeesDiscounted: money(feeDiscount), loanDebtDiscounted: money(loanDiscount),
        activityDebtDiscounted: money(activityDiscount), salesDebtDiscounted: money(salesDiscount), otherDebtDiscounted: money(otherDebtDiscount),
        debtsDiscounted: money(debtsDiscounted),
        totalGain: money(totalGain), totalDiscountsApplied: money(debtsDiscounted),
        totalPendingPayable: money(totalPendingPayable),
        outstandingRaffle: money(outstandingRaffle), outstandingLoan: money(outstandingLoan),
        outstandingActivity: money(outstandingActivity), outstandingSales: money(outstandingSales), outstandingOther: money(outstandingOther),
        finalAmount: money(available - debtsDiscounted),
        activityPayments: activityPayments.payments,
        salesPayments: salesPayments.payments,
        otherDebtPayments: otherDebtPayments.payments,
        loanPayments: computePayment(memberLoans[index], loanDiscount)
      };
    });
    const nextInterest = sum(planned.flatMap((item) => item.loanPayments.map((payment) => payment.interest)));
    if (nextInterest === extraInterest) {
      const commissionDetails = {
        activity: { percent: Number(activityRate), base: money(activityIncome), calculated: money(activityCommission), applied: money(payableActivityCommission) },
        loan: { percent: Number(loanRate), base: money(loanCommissionBase), calculated: money(loanCommission), applied: money(payableLoanCommission) },
        raffle: {
          percent: Number(raffleRate), base: "0.00",
          calculated: money(sum(raffleAdmin)), applied: money(sum(raffleAdmin)), rates: []
        }
      };
      const reconciliation = [
        { concept: "activities", expected: distributableActivityProfit, calculated: sum([...activityShares, payableActivityCommission, excludedActivityGain]) },
        { concept: "loans", expected: interestTotal, calculated: sum([...loanShares, payableLoanCommission]) },
        { concept: "raffles", expected: totalRaffleDistribution, calculated: sum([...raffleGains, ...raffleAdmin]) },
        { concept: "savings", expected: sum(liquidationSavings), calculated: sum(planned.map((item) => cents(item.savings))) },
        { concept: "totalGain", expected: sum(planned.map((item) => cents(item.totalGain))), calculated: sum(planned.map((item) => cents(item.totalGain))) },
        {
          concept: "finalAmount",
          expected: sum(planned.map((item) => cents(item.finalAmount))),
          calculated: sum(planned.map((item) => sum([cents(item.savings), cents(item.totalGain), -cents(item.totalDiscountsApplied)])))
        }
      ].map((check) => ({
        ...check,
        difference: check.expected - check.calculated,
        expected: money(check.expected),
        calculated: money(check.calculated),
        differenceAmount: money(check.expected - check.calculated)
      }));
      const financialReconciliation = {
        passed: reconciliation.every((check) => check.difference === 0),
        checks: reconciliation.map(({ concept, expected, calculated, differenceAmount }) => ({ concept, expected, calculated, difference: differenceAmount }))
      };
      if (!financialReconciliation.passed) {
        warnings.push(`Inconsistencia financiera: ${reconciliation.filter((check) => check.difference !== 0).map((check) => `${check.concept} ${money(check.difference)}`).join(", ")}. Actualice los registros antes de liquidar.`);
      }
      state = {
        items: planned, totalSavings: money(sum(liquidationSavings)), totalProfit: money(profit),
        commissionTotal: money(sum([payableActivityCommission, payableLoanCommission, sum(raffleAdmin)])),
        financialSummary: (() => {
          const loanPrincipal = sum(allVigenciaLoans.map((loan) => cents(loan.principal ?? "0.00")));
          const capitalPending = sum(allVigenciaLoans.map((loan) => cents(loan.balance ?? "0.00")));
          const generatedInterestTotal = sum(allVigenciaLoans.map((loan) => cents(loan.generatedInterest ?? "0.00")));
          const pendingInterestTotal = sum(allVigenciaLoans.map((loan) => cents(loan.pendingInterest ?? "0.00")));
          const capitalRecovered = sum(payments.map((payment) => cents(payment.principal ?? "0.00")));
          const interestCollected = sum(payments.map((payment) => cents(payment.interest ?? "0.00")));
          const totalCollected = sum(payments.map((payment) => cents(payment.amount ?? "0.00")));
          const debtByConcept = {
            activities: sum(activityDebt),
            sales: sum(salesDebt),
            raffles: sum(feeTotals),
            loans: sum(allVigenciaLoans.flatMap((loan) => [cents(loan.balance ?? "0.00"), cents(loan.pendingInterest ?? "0.00")])),
            other: sum(otherDebtTotals)
          };
          debtByConcept.total = sum(Object.values(debtByConcept));
          const membersWithDebt = members.reduce((count, _, index) => count + Number(
            feeTotals[index] + loanTotals[index] + activityDebt[index] + salesDebt[index] + otherDebtTotals[index] > 0
          ), 0);
          return {
            totalAhorrado: money(sum(memberSavings)),
            ahorrosIncluidosLiquidacion: money(sum(liquidationSavings)),
            ahorrosExcluidosLiquidacion: money(sum(memberSavings) - sum(liquidationSavings)),
            activityIncomeDirect: money(sum(activities.map((activity) => cents(activity.income ?? "0.00")))),
            activitySalesIncome: money(sum(activityFinancials.map((summary) => cents(summary.salesIncome)))),
            activityIncome: money(activityIncome),
            activityCostsDirect: money(sum(activities.map((activity) => cents(activity.costs ?? "0.00")))),
            activitySalesCosts: money(sum(activityFinancials.map((summary) => cents(summary.salesCosts)))),
            activityCosts: money(activityCosts),
            gananciasActividades: money(activityProfit),
            gananciasActividadesDistribuidas: money(sum(planned.map((item) => cents(item.activityGain)))),
            gananciasActividadRetenidasPorExclusion: money(excludedActivityGain),
            comisionActividades: money(payableActivityCommission),
            gananciasPrestamos: money(sum(planned.map((item) => sum([cents(item.loanGain), cents(item.loanCommission)])))),
            interesesGenerados: money(generatedInterestTotal),
            interesesRecaudados: money(interestCollected),
            interesesPendientes: money(pendingInterestTotal),
            totalPrestado: money(loanPrincipal),
            capitalRecuperado: money(capitalRecovered),
            carteraPendiente: money(capitalPending),
            totalCarteraPrestamos: money(sum([capitalPending, pendingInterestTotal])),
            totalRecaudadoPrestamos: money(totalCollected),
            gananciasRifas: money(sum(raffleGains)),
            comisionRifas: money(sum(raffleAdmin)),
            deudasPorConcepto: Object.fromEntries(Object.entries(debtByConcept).map(([key, amount]) => [key, money(amount)])),
            deudasPendientes: money(debtByConcept.total),
            sociosActivos: members.length,
            sociosExcluidosLiquidacion: excludedMemberIds.size,
            prestamosActivos: allVigenciaLoans.filter((loan) => loan.status === "ACTIVO").length,
            prestamosFinalizados: allVigenciaLoans.filter((loan) => ["FINALIZADO", "PAGADO"].includes(loan.status)).length,
            prestamosCancelados: allVigenciaLoans.filter((loan) => cents(loan.balance ?? "0.00") === 0 && cents(loan.pendingInterest ?? "0.00") === 0).length,
            prestamosConDeuda: allVigenciaLoans.filter((loan) => cents(loan.balance ?? "0.00") > 0 || cents(loan.pendingInterest ?? "0.00") > 0).length,
            sociosConDeudaVigente: membersWithDebt,
            totalGain: money(sum(planned.map((item) => cents(item.totalGain)))),
            gananciasDistribuidas: money(sum(planned.map((item) => cents(item.totalGain)))),
            comisionAdministrativa: money(sum([payableActivityCommission, payableLoanCommission, sum(raffleAdmin)])),
            totalDiscountsApplied: money(sum(planned.map((item) => cents(item.totalDiscountsApplied)))),
            totalPendingPayable: money(sum(planned.map((item) => cents(item.totalPendingPayable)))),
            valorTotalEntregar: money(sum(planned.map((item) => cents(item.finalAmount))))
          };
        })(),
        financialReconciliation,
        distributionConfig: liquidationConfig,
        distributionDetails: {
          version: 1,
          calculatedAt: calculatedAt.toISOString(),
          concepts: {
            savings: { method: liquidationConfig.concepts.savings.method, source: "SIN_FUENTE_DE_GANANCIA", total: "0.00" },
            loans: { method: liquidationConfig.concepts.loans.method, source: "INTERESES_NETOS", total: money(loanPool) },
            activities: { method: liquidationConfig.concepts.activities.method, source: "GANANCIAS_DE_PARTICIPANTES", total: money(activityPool) },
            raffles: { method: liquidationConfig.concepts.raffles.method, source: "DISTRIBUCIONES_DE_SORTEOS_CERRADOS", total: money(totalRaffleDistribution) }
          }
        },
        collectedInterest: money(interestTotal), commissionDetails,
        commissionNote: commissionNote(commissionDetails)
      };
      break;
    }
    extraInterest = nextInterest;
  }
  if (!state) throw conflict("El cálculo de intereses no convergió; revise las deudas antes de liquidar.");
  return { ...state, blockers: [...new Set(warnings)] };
}

export async function loadSettlement(tx, vigenciaId, { allowPending = false, allowClosed = false, calculatedById = null, calculatedAt = new Date() } = {}) {
  const vigencia = await tx.vigencia.findFirst({ where: { id: vigenciaId, deletedAt: null } });
  if (!vigencia) throw Object.assign(new Error("Vigencia no encontrada"), { status: 404 });
  const isClosed = vigencia.status === "CERRADA" || (vigencia.status === "LIQUIDADA" && Boolean(vigencia.closedAt));
  if (isClosed && !allowClosed) {
    throw conflict("No es posible modificar la liquidación porque la vigencia ya se encuentra cerrada.");
  }
  if (vigencia.status === "LIQUIDADA" && !isClosed && !allowPending) throw conflict("La vigencia ya tiene una liquidación pendiente de aprobación.");
  if (!["ABIERTA", "LIQUIDADA", ...(allowClosed ? ["CERRADA"] : [])].includes(vigencia.status)) throw conflict("El estado de la vigencia no permite liquidar.");
  const [members, savings, activities, payments, loans, allVigenciaLoans, otherDebts, fees, monthly, monthlyRaffles, legacy, openDraws, existing, raffleLiquidationDecisions] = await Promise.all([
    tx.member.findMany({ where: { vigenciaId, status: "ACTIVO", deletedAt: null }, orderBy: { id: "asc" } }),
    tx.saving.findMany({ where: { vigenciaId, deletedAt: null, date: { lte: new Date() } }, orderBy: { id: "asc" } }),
    tx.activity.findMany({
      where: { vigenciaId, deletedAt: null },
      include: { participants: { include: { payments: true }, orderBy: { memberId: "asc" } }, sales: { include: { payments: true } } },
      orderBy: { id: "asc" }
    }),
    tx.loanPayment.findMany({ where: { annulledAt: null, loan: { vigenciaId, deletedAt: null } }, orderBy: { id: "asc" } }),
    tx.loan.findMany({ where: { deletedAt: null, OR: [{ balance: { gt: 0 } }, { pendingInterest: { gt: 0 } }] }, orderBy: [{ date: "asc" }, { id: "asc" }] }),
    tx.loan.findMany({ where: { vigenciaId, deletedAt: null }, select: { principal: true, balance: true, pendingInterest: true, generatedInterest: true, status: true } }),
    tx.debt.findMany({ where: { vigenciaId, status: "PENDIENTE", deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    tx.raffleMemberPayment.findMany({ where: { paidAt: null, annulledAt: null, raffleMonth: { program: { vigenciaId } } }, orderBy: [{ raffleMonth: { drawAt: "asc" } }, { id: "asc" }] }),
    tx.raffleProgramDistribution.findMany({ where: { raffleMonth: { finalizedAt: { not: null }, program: { vigenciaId } } }, orderBy: { id: "asc" } }),
    tx.raffleMonth.findMany({
      where: { finalizedAt: { not: null }, program: { vigenciaId } },
      select: { collectedAmount: true, adminCommission: true, commissionPercent: true }
    }),
    tx.raffle.findMany({ where: { vigenciaId, deletedAt: null }, include: { distributions: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" } }),
    tx.raffleMonth.count({ where: { program: { vigenciaId }, finalizedAt: null } }),
    tx.liquidation.count({ where: { vigenciaId } }),
    tx.auditLog?.findMany ? tx.auditLog.findMany({
      where: {
        entity: "raffle_liquidation", action: "RAFFLE_LIQUIDATION_DECISION",
        entityId: { startsWith: `${vigenciaId}:` }
      },
      orderBy: { createdAt: "desc" },
      select: { entityId: true, metadata: true }
    }) : Promise.resolve([])
  ]);
  if (existing && !(allowPending && vigencia.status === "LIQUIDADA" && !vigencia.closedAt) && !(allowClosed && isClosed)) {
    throw conflict("Ya existen registros de liquidación para esta vigencia; deben revisarse antes del cierre.");
  }
  const reconciledActivities = recalculateActivityParticipantGains(members, savings, activities);
  const decisionPrefix = `${vigenciaId}:`;
  const activeMemberIds = new Set(members.map(({ id }) => id));
  const seenDecisionMembers = new Set();
  const excludedMemberIds = new Set();
  for (const decision of raffleLiquidationDecisions) {
    if (!decision.entityId?.startsWith(decisionPrefix)) continue;
    const memberId = decision.entityId.slice(decisionPrefix.length);
    if (seenDecisionMembers.has(memberId)) continue;
    seenDecisionMembers.add(memberId);
    if (activeMemberIds.has(memberId) && decision.metadata?.include === false) excludedMemberIds.add(memberId);
  }
  const legacyDistributions = legacy.flatMap((raffle) => {
    if (!raffle.distributions.length && raffle.winnerId && cents(raffle.prize) && !cents(raffle.collectedAmount)) {
      return [{ id: `premio-historico-${raffle.id}`, memberId: raffle.winnerId, type: "GANADOR", amount: raffle.prize }];
    }
    return raffle.distributions;
  });
  const result = calculateSettlement({
    members, savings, activities: reconciledActivities, payments, loans, allVigenciaLoans, fees, otherDebts, distributions: [...monthly, ...legacyDistributions],
    rates: vigencia,
    distributionConfig: vigencia.distributionConfig,
    vigencia,
    calculatedAt,
    excludedMemberIds
  });
  const monthlyCommission = sum(monthlyRaffles.map((raffle) => cents(raffle.adminCommission)));
  const rateTotals = new Map();
  for (const raffle of monthlyRaffles) {
    const percent = Number(raffle.commissionPercent);
    const row = rateTotals.get(percent) || { percent, base: 0, commission: 0 };
    row.base = sum([row.base, cents(raffle.collectedAmount)]);
    row.commission = sum([row.commission, cents(raffle.adminCommission)]);
    rateTotals.set(percent, row);
  }
  const legacyCommission = sum(legacy.flatMap((raffle) =>
    raffle.distributions.filter((distribution) => distribution.type === "ADMINISTRADOR").map((distribution) => cents(distribution.amount))
  ));
  result.commissionDetails.raffle.calculated = money(sum([monthlyCommission, legacyCommission]));
  result.commissionDetails.raffle.applied = money(sum([monthlyCommission, legacyCommission]));
  result.commissionDetails.raffle.rates = [...rateTotals.values()].map(({ percent, base, commission }) => ({
    percent, base: money(base), commission: money(commission)
  }));
  result.commissionNote = commissionNote(result.commissionDetails);
  for (const raffle of legacy) {
    const recordedWinnerPrize = raffle.winnerId && cents(raffle.prize) && !cents(raffle.collectedAmount);
    if (!raffle.distributions.length && !recordedWinnerPrize && (cents(raffle.collectedAmount) || cents(raffle.prize))) result.blockers.push(`La rifa histórica ${raffle.id} no tiene distribuciones registradas; revise sus beneficiarios.`);
  }
  const publicResult = {
    vigencia: { id: vigencia.id, year: vigencia.year, status: vigencia.status },
    ...result,
    calculatedById,
    notices: openDraws ? [`Hay ${openDraws} sorteo(s) sin cerrar; no se incluyen distribuciones futuras.`] : []
  };
  const stableResult = { ...publicResult, calculatedById: null };
  stableResult.distributionDetails = { ...publicResult.distributionDetails };
  delete stableResult.distributionDetails.calculatedAt;
  const fingerprint = createHash("sha256").update(JSON.stringify({ publicResult: stableResult, loans, fees })).digest("hex");
  return { ...publicResult, fingerprint, loans, fees };
}

async function createLiquidationRows(tx, settlement) {
  for (const item of settlement.items) {
    await tx.liquidation.create({ data: {
      vigenciaId: settlement.vigencia.id, memberId: item.memberId, savings: item.savings,
      activityGain: item.activityGain, loanGain: item.loanGain, raffleGain: item.raffleGain,
      adminCommission: item.adminCommission, raffleFeesDiscounted: item.raffleFeesDiscounted,
      debtsDiscounted: item.debtsDiscounted, finalAmount: item.finalAmount, roleSnapshot: item.roleSnapshot,
      commissionNote: settlement.commissionNote, totalGain: item.totalGain,
      totalDiscountsApplied: item.totalDiscountsApplied, totalPendingPayable: item.totalPendingPayable,
      ...(settlement.distributionConfig ? { distributionConfigSnapshot: settlement.distributionConfig } : {}),
      ...(item.distributionDetails ? { distributionDetails: item.distributionDetails } : {}),
      ...(settlement.distributionDetails?.calculatedAt
        ? { calculatedAt: new Date(settlement.distributionDetails.calculatedAt) }
        : {}),
      ...(settlement.calculatedById ? { calculatedById: settlement.calculatedById } : {})
    } });
  }
}

export async function saveProvisionalSettlement(tx, settlement, calculatedById = settlement.calculatedById) {
  if (settlement.blockers.length) throw conflict(settlement.blockers.join(" "));
  if (settlement.financialReconciliation && !settlement.financialReconciliation.passed) {
    throw conflict("No se puede liquidar: los totales financieros no coinciden con la conciliación.");
  }
  if (settlement.vigencia.status !== "ABIERTA") throw conflict("Solo se puede liquidar una vigencia abierta.");
  await createLiquidationRows(tx, { ...settlement, calculatedById });
  const updated = await tx.vigencia.updateMany({
    where: { id: settlement.vigencia.id, status: "ABIERTA", closedAt: null },
    data: { status: "LIQUIDADA", closedAt: null }
  });
  if (updated.count !== 1) throw conflict("La vigencia cambió durante la liquidación.");
}

const settlementFields = [
  "savings", "activityGain", "loanGain", "raffleGain", "adminCommission",
  "raffleFeesDiscounted", "debtsDiscounted", "finalAmount", "totalGain",
  "totalDiscountsApplied", "totalPendingPayable"
];

export function assertSettlementMatches(records, settlement) {
  if (records.length !== settlement.items.length) throw conflict("La liquidación guardada está incompleta; reabra y genere nuevamente la liquidación.");
  const savedByMember = new Map(records.map((record) => [record.memberId, record]));
  for (const item of settlement.items) {
    const saved = savedByMember.get(item.memberId);
    if (!saved || settlementFields.some((field) => cents(saved[field]) !== cents(item[field]))) {
      throw conflict("La liquidación guardada no coincide con los saldos actuales; reabra y genere nuevamente la liquidación.");
    }
    if (saved.distributionConfigSnapshot && JSON.stringify(saved.distributionConfigSnapshot) !== JSON.stringify(settlement.distributionConfig)) {
      throw conflict("La configuración de distribución cambió desde la vista previa; reabra y genere nuevamente la liquidación.");
    }
    if (saved.distributionDetails && JSON.stringify(saved.distributionDetails) !== JSON.stringify(item.distributionDetails)) {
      throw conflict("Los indicadores de distribución cambiaron desde la vista previa; reabra y genere nuevamente la liquidación.");
    }
  }
  return true;
}

export async function reopenSettlement(tx, vigenciaId) {
  const vigencia = await tx.vigencia.findFirst({ where: { id: vigenciaId, deletedAt: null } });
  if (!vigencia) throw Object.assign(new Error("Vigencia no encontrada"), { status: 404 });
  if (vigencia.status === "CERRADA" || (vigencia.status === "LIQUIDADA" && vigencia.closedAt)) {
    throw conflict("No es posible reabrir la liquidación porque la vigencia ya se encuentra cerrada.");
  }
  if (vigencia.status !== "LIQUIDADA") throw conflict("Solo se puede reabrir una liquidación pendiente de aprobación.");
  const records = await tx.liquidation.count({ where: { vigenciaId } });
  if (!records) throw conflict("No existe una liquidación registrada para reabrir.");
  await tx.liquidation.deleteMany({ where: { vigenciaId } });
  const updated = await tx.vigencia.updateMany({
    where: { id: vigenciaId, status: "LIQUIDADA", closedAt: null },
    data: { status: "ABIERTA", closedAt: null }
  });
  if (updated.count !== 1) throw conflict("La vigencia cambió durante la reapertura.");
  return { vigencia, recordCount: records, status: "ABIERTA" };
}

export async function saveSettlement(tx, settlement, userId, {
  persistLiquidations = true,
  targetStatus = "CERRADA"
} = {}) {
  if (settlement.blockers.length) throw conflict(settlement.blockers.join(" "));
  if (settlement.financialReconciliation && !settlement.financialReconciliation.passed) {
    throw conflict("No se puede cerrar: los totales financieros no coinciden con la conciliación.");
  }
  const now = new Date();
  for (const item of settlement.items) {
    const fees = settlement.fees.filter((fee) => fee.memberId === item.memberId);
    const allocations = allocateRaffleFeeDiscount(fees, item.raffleFeesDiscounted);
    if (allocations.remaining !== "0.00") throw conflict("No fue posible aplicar el descuento de rifas.");
    for (const allocation of allocations.allocations) {
      const fee = fees.find((row) => row.id === allocation.id);
      const changed = await tx.raffleMemberPayment.updateMany({
        where: { id: fee.id, paidAt: null, annulledAt: null, discountedAmount: fee.discountedAmount },
        data: { discountedAmount: money(sum([cents(fee.discountedAmount), cents(allocation.amount)])), discountedAt: now }
      });
      if (changed.count !== 1) throw conflict("Una cuota de rifa cambió durante la liquidación.");
    }
    for (const payment of item.loanPayments) {
      if (!payment.interest && !payment.principal) continue;
      const loan = settlement.loans.find((row) => row.id === payment.id);
      const balance = money(cents(loan.balance) - payment.principal);
      const pendingInterest = money(cents(loan.pendingInterest) - payment.interest);
      const changed = await tx.loan.updateMany({
        where: { id: loan.id, balance: loan.balance, pendingInterest: loan.pendingInterest, deletedAt: null },
        data: { balance, pendingInterest, status: balance === "0.00" && pendingInterest === "0.00" ? "FINALIZADO" : loan.status }
      });
      if (changed.count !== 1) throw conflict("Un préstamo cambió durante la liquidación.");
      await tx.loanPayment.create({ data: {
        loanId: loan.id, amount: money(payment.principal + payment.interest), principal: money(payment.principal),
        interest: money(payment.interest), mora: 0, previousBalance: loan.balance, newBalance: balance,
        observations: `Descuento automático en liquidación de vigencia ${settlement.vigencia.year}`, recordedBy: userId
      } });
    }
    if (persistLiquidations) {
      await tx.liquidation.create({ data: {
        vigenciaId: settlement.vigencia.id, memberId: item.memberId, savings: item.savings,
        activityGain: item.activityGain, loanGain: item.loanGain, raffleGain: item.raffleGain,
        adminCommission: item.adminCommission, raffleFeesDiscounted: item.raffleFeesDiscounted,
        debtsDiscounted: item.debtsDiscounted, finalAmount: item.finalAmount, roleSnapshot: item.roleSnapshot,
        commissionNote: settlement.commissionNote, totalGain: item.totalGain,
        totalDiscountsApplied: item.totalDiscountsApplied, totalPendingPayable: item.totalPendingPayable,
        ...(settlement.distributionConfig ? { distributionConfigSnapshot: settlement.distributionConfig } : {}),
        ...(item.distributionDetails ? { distributionDetails: item.distributionDetails } : {}),
        ...(settlement.distributionDetails?.calculatedAt
          ? { calculatedAt: new Date(settlement.distributionDetails.calculatedAt) }
          : {}),
        calculatedById: userId
      } });
    }
    for (const payment of item.activityPayments) {
      await tx.activityParticipantPayment.create({ data: {
        activityId: payment.activityId,
        memberId: payment.memberId,
        amount: money(payment.amount),
        observations: `Descuento automático en liquidación de vigencia ${settlement.vigencia.year}`,
        recordedById: userId
      } });
    }
    for (const payment of item.salesPayments) {
      await tx.activitySalePayment.create({ data: {
        saleId: payment.saleId,
        amount: money(payment.amount),
        observations: `Descuento automático en liquidación de vigencia ${settlement.vigencia.year}`,
        recordedById: userId
      } });
    }
    for (const payment of item.otherDebtPayments) {
      const changed = await tx.debt.updateMany({
        where: { id: payment.debtId, memberId: item.memberId, status: "PENDIENTE", deletedAt: null, amount: money(payment.pending) },
        data: { status: "DESCONTADA" }
      });
      if (changed.count !== 1) throw conflict("Una obligación pendiente cambió durante la liquidación.");
    }
  }
  const closed = await tx.vigencia.updateMany({
    where: { id: settlement.vigencia.id, status: settlement.vigencia.status, closedAt: null },
    data: { status: targetStatus, closedAt: targetStatus === "CERRADA" ? now : null }
  });
  if (closed.count !== 1) throw conflict("La vigencia cambió durante la liquidación.");
}
