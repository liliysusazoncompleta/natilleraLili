export function dashboardWithOfficialDebtTotals(dashboard, pendingDebts, loanSummary) {
  const financialSummary = dashboard.financialSummary || {};
  const memberDebts = (pendingDebts.items || []).filter((item) =>
    item.memberId && Number(item.totals?.total || 0) > 0
  );
  const officialValues = {
    totalAhorrado: financialSummary.totalAhorrado ?? dashboard.totalAhorrado,
    totalPrestado: financialSummary.totalPrestado ?? loanSummary.capitalPrestadoTotal,
    carteraPendiente: financialSummary.carteraPendiente ?? loanSummary.capitalPendiente,
    capitalRecuperado: financialSummary.capitalRecuperado ?? loanSummary.capitalRecuperado,
    interesesGenerados: financialSummary.interesesGenerados ?? loanSummary.interesesGenerados,
    interesesRecaudados: financialSummary.interesesRecaudados ?? loanSummary.interesesRecaudados,
    interesesPendientes: financialSummary.interesesPendientes ?? loanSummary.interesesPendientes,
    prestamosActivos: financialSummary.prestamosActivos ?? loanSummary.prestamosActivos,
    prestamosFinalizados: financialSummary.prestamosFinalizados ?? loanSummary.prestamosFinalizados,
    prestamosCancelados: financialSummary.prestamosCancelados ?? loanSummary.prestamosCancelados,
    prestamosConDeuda: financialSummary.prestamosConDeuda ?? loanSummary.prestamosConDeuda,
    totalCarteraPrestamos: financialSummary.totalCarteraPrestamos ?? loanSummary.carteraTotal,
    totalRecaudadoPrestamos: financialSummary.totalRecaudadoPrestamos ?? loanSummary.totalRecaudado,
    deudasPendientes: financialSummary.deudasPendientes ?? pendingDebts.totals.total,
    deudasPorConcepto: financialSummary.deudasPorConcepto ?? pendingDebts.totals,
    sociosConDeudaVigente: financialSummary.sociosConDeudaVigente ?? memberDebts.length,
    gananciasActividades: financialSummary.gananciasActividades ?? dashboard.gananciasActividades,
    gananciasPrestamos: financialSummary.gananciasPrestamos ?? dashboard.gananciasPrestamos,
    gananciasRifas: financialSummary.gananciasRifas ?? dashboard.gananciasRifas,
    valorTotalEntregar: financialSummary.valorTotalEntregar ?? dashboard.valorTotalEntregar
  };
  return Object.fromEntries(Object.entries({ ...dashboard, ...officialValues }).filter(([field]) =>
    !Object.hasOwn(officialValues, field) || Object.hasOwn(dashboard, field) || Object.hasOwn(financialSummary, field)
  ));
}
