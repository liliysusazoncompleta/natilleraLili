export const roleFieldCatalog = Object.freeze({
  dashboard: [
    "totalAhorrado", "totalPrestado", "carteraPendiente", "deudasPendientes", "capitalRecuperado",
    "interesesPendientes", "interesesGenerados", "interesesRecaudados", "prestamosActivos",
    "prestamosFinalizados", "prestamosCancelados", "prestamosConDeuda", "totalCarteraPrestamos",
    "totalRecaudadoPrestamos", "sociosConDeudaVigente", "deudasPorConcepto", "sociosActivos",
    "gananciasActividades", "gananciasPrestamos", "gananciasRifas", "comisionAdministrativa",
    "valorTotalEntregar", "numeroRifa", "gananciasPropias", "valorProyectadoLiquidacion", "rifasPendientes",
    "totalPendingPayable", "totalDiscountsApplied", "gananciasDistribuidas"
  ],
  socios: [
    "firstName", "lastName", "document", "phone", "address", "email", "birthDate", "joinedAt",
    "raffleNumber", "raffleNumberRegisteredAt", "status", "role", "vigencia"
  ],
  usuarios: ["firstName", "lastName", "email", "username", "document", "role", "status", "member"],
  ahorros: ["date", "amount", "observation", "member", "vigencia", "vigenciaYear"],
  prestamos: [
    "borrowerName", "type", "principal", "balance", "pendingInterest", "generatedInterest", "rate",
    "installments", "date", "status", "member", "vigencia", "payments", "capitalPrestadoTotal",
    "capitalRecuperado", "capitalPendiente", "interesesGenerados", "interesesPendientes",
    "interesesRecaudados", "carteraTotal", "totalRecaudado", "prestamosActivos",
    "prestamosFinalizados", "prestamosCancelados", "prestamosConDeuda", "sociosConDeuda",
    "sociosAlDia", "gananciasDistribuibles"
  ],
  pagos: ["date", "amount", "principal", "interest", "mora", "previousBalance", "newBalance", "observations", "loan", "annulledAt"],
  actividades: [
    "name", "description", "date", "participantCost", "income", "costs", "participants", "sales",
    "gain", "payments", "member", "product", "quantity", "totalCost", "amountDue", "amountPaid",
    "pending", "paidAt", "unitPrice", "unitCost", "products", "balance"
  ],
  rifas: [
    "date", "winningNumber", "winner", "prize", "distributions", "month", "drawAt", "finalizedAt",
    "monthlyAmount", "programMonthlyAmount", "vigencia", "hasWinner", "winnerCount", "winners",
    "winnerMemberId", "collectedAmount", "adminCommission", "projection", "winnerAmount",
    "noWinnerAmount", "eligibleCount", "noWinnerShares", "entries", "program",
    "paidAt", "discountedAt", "annulledAt", "discountedAmount", "status", "eligible", "amount", "member", "type"
  ],
  deudas: [
    "concept", "principal", "capitalPendiente", "interesesPendientes", "amount", "totalAbonado",
    "lastPaymentDate", "status", "dueDate", "member", "loan", "vigencia", "memberName", "paymentHistoryMismatch",
    "activities", "sales", "raffles", "loans", "totals", "name", "date", "amountDue",
    "amountPaid", "pending", "month", "drawAt", "type", "borrowerName", "capital", "interest",
    "product", "quantity", "total"
  ],
  liquidaciones: [
    "savings", "activityGain", "loanGain", "raffleGain", "adminCommission", "raffleCommission",
    "annualCommission", "activityCommission", "loanCommission", "gananciasAdministradores", "commissionNote", "raffleFeesDiscounted",
    "debtsDiscounted", "totalGain", "totalDiscountsApplied", "totalPendingPayable", "finalAmount", "member", "vigencia",
    "distributionConfigSnapshot", "distributionDetails", "calculatedAt", "calculatedById"
  ],
  vigencias: [
    "year", "status", "startDate", "closedAt", "collectionFrequencyDays", "lastPaymentDate",
    "activityCommissionPercent", "loanCommissionPercent", "raffleCommissionPercent", "allowMultipleRaffleWinners"
  ],
  reportes: [
    "savings", "principal", "balance", "pendingInterest", "generatedInterest", "activityGain",
    "loanGain", "raffleGain", "adminCommission", "raffleCommission", "annualCommission",
    "activityCommission", "loanCommission", "gananciasAdministradores", "raffleFeesDiscounted", "debtsDiscounted",
    "totalGain", "totalDiscountsApplied", "totalPendingPayable", "finalAmount",
    "balanceGeneral", "carteraPrestada", "carteraPendiente", "totalLiquidado"
  ],
  reglas: [
    "title", "description", "content", "status", "publishedAt", "year", "startDate",
    "modificationDeadline", "canModify", "daysRemaining", "currentVersion", "versions",
    "contacts", "version", "fileName", "fileSize", "uploadedBy", "name", "email",
    "contactType", "jobTitle", "phone", "city", "department", "hours", "observations", "active"
  ],
  configuracion: ["collectionFrequencyDays", "lastPaymentDate", "activityCommissionPercent", "loanCommissionPercent", "raffleCommissionPercent", "allowMultipleRaffleWinners"],
  permisos: ["role", "module", "action", "visible"]
});

export const adminOnlyFieldNames = new Set([
  "adminCommission", "raffleCommission", "annualCommission", "activityCommission",
  "loanCommission", "commissionNote", "comisionAdministrativa", "gananciasAdministradores", "gananciaAdministrador",
  "utilidadAdministrador", "gananciasDeAdministradores", "utilidadesAdministradores", "distributionConfigSnapshot",
  "distributionDetails", "calculatedAt", "calculatedById"
]);

const privateMemberFields = new Set(["document", "phone", "address", "email"]);
const privateUserFields = new Set(["document", "email", "username"]);
const relationshipIdFields = new Set([
  "id", "vigenciaId", "memberId", "loanId", "activityId", "winnerId",
  "raffleMonthId", "saleId", "productId", "userId"
]);

export function defaultFieldVisibility(role, module, field) {
  if (role !== "ADMINISTRADOR" && adminOnlyFieldNames.has(field)) return false;
  if (role !== "ADMINISTRADOR" && module === "socios" && privateMemberFields.has(field)) return false;
  if (role !== "ADMINISTRADOR" && module === "usuarios" && privateUserFields.has(field)) return false;
  return true;
}

export function filterActivityFinancialSummary(role, summary, configured = {}) {
  if (role !== "ADMINISTRADOR" || !summary) return {};
  const dependencies = {
    directIncome: ["income"],
    directCosts: ["costs"],
    activityGain: ["income", "costs", "gain"],
    salesIncome: ["sales"],
    salesCosts: ["sales"],
    salesGain: ["sales", "gain"],
    totalIncome: ["income", "sales"],
    totalCosts: ["costs", "sales"],
    gain: ["income", "costs", "sales", "gain"],
    participantsPending: ["participants", "participantCost", "payments"],
    salesPending: ["sales", "payments"],
    totalPending: ["participants", "participantCost", "sales", "payments"]
  };
  return Object.fromEntries(Object.entries(summary).filter(([field]) =>
    dependencies[field]?.every((dependency) => configured[dependency] ?? defaultFieldVisibility(role, "actividades", dependency))
  ));
}

export function filterVisibleFields(role, module, item, configured = {}) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const allowed = new Set(roleFieldCatalog[module] || []);
  const result = {};
  for (const [field, value] of Object.entries(item)) {
    if (relationshipIdFields.has(field)) {
      result[field] = value;
      continue;
    }
    if (!allowed.has(field)) continue;
    const visible = configured[field] ?? defaultFieldVisibility(role, module, field);
    if (!visible || (role !== "ADMINISTRADOR" && adminOnlyFieldNames.has(field))) continue;
    result[field] = value;
  }
  return result;
}

export function visibleReportColumns(role, columns, fields) {
  if (role === "ADMINISTRADOR") return columns.map((column, index) => ({ column, index }));
  return columns
    .map((column, index) => ({ column, index }))
    .filter(({ index }) => !adminOnlyFieldNames.has(fields[index]));
}
