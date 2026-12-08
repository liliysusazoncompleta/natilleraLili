export function activitySalesScope(role, memberId, activityId) {
  const isMember = role === "SOCIO";
  return {
    activityWhere: {
      id: activityId,
      deletedAt: null,
      ...(isMember ? {
        OR: [
          { participants: { some: { memberId } } },
          { sales: { some: { memberId } } }
        ]
      } : {})
    },
    salesWhere: {
      activityId,
      ...(isMember ? { memberId } : {})
    }
  };
}

export function canManageActivitySales(role, vigenciaStatus) {
  return role === "ADMINISTRADOR" && vigenciaStatus === "ABIERTA";
}
