export function normalizeActivitySales(items) {
  if (!Array.isArray(items)) return [];
  return items.map((sale) => ({
    ...sale,
    payments: Array.isArray(sale.payments) ? sale.payments : []
  }));
}

export function summarizeActivitySales(sales) {
  return sales.reduce((summary, sale) => ({
    totalPurchases: summary.totalPurchases + (Number(sale.amountDue) || 0),
    totalPending: summary.totalPending + (Number(sale.balance) || 0),
    purchaseCount: summary.purchaseCount + 1
  }), { totalPurchases: 0, totalPending: 0, purchaseCount: 0 });
}

export function activitySalePaymentStatus(sale) {
  if (Number(sale.balance) <= 0) return "Pagada";
  return Number(sale.amountPaid) > 0 ? "Abonada" : "Pendiente";
}

export function activitySaleObservations(sale) {
  return [...new Set(sale.payments.map((payment) => payment.observations).filter(Boolean))].join(" · ");
}
