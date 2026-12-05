export function dashboardWithOfficialDebtTotals(dashboard, pendingDebts, loanSummary) {
  const memberDebts = (pendingDebts.items || []).filter((item) =>
    item.memberId && Number(item.totals?.total || 0) > 0
  );
  const officialValues = {
    totalPrestado: loanSummary.capitalPrestadoTotal,
    carteraPendiente: loanSummary.capitalPendiente,
    capitalRecuperado: loanSummary.capitalRecuperado,
    interesesGenerados: loanSummary.interesesGenerados,
    interesesRecaudados: loanSummary.interesesRecaudados,
    interesesPendientes: loanSummary.interesesPendientes,
    prestamosActivos: loanSummary.prestamosActivos,
    prestamosFinalizados: loanSummary.prestamosFinalizados,
    prestamosCancelados: loanSummary.prestamosCancelados,
    prestamosConDeuda: loanSummary.prestamosConDeuda,
    totalCarteraPrestamos: loanSummary.carteraTotal,
    totalRecaudadoPrestamos: loanSummary.totalRecaudado,
    deudasPendientes: pendingDebts.totals.total,
    deudasPorConcepto: pendingDebts.totals,
    sociosConDeudaVigente: memberDebts.length
  };
  return Object.fromEntries(Object.entries({ ...dashboard, ...officialValues }).filter(([field]) =>
    !Object.hasOwn(officialValues, field) || Object.hasOwn(dashboard, field)
  ));
}
