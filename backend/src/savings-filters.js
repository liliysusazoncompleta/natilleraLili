export function buildSavingsWhere(role, memberId, query = {}) {
  const where = { deletedAt: null };
  if (role === "SOCIO") {
    where.memberId = memberId;
  } else if (query.memberId) {
    where.memberId = query.memberId;
  }
  if (query.vigenciaId) where.vigenciaId = query.vigenciaId;
  if (query.search) {
    where.OR = [
      { observation: { contains: query.search, mode: "insensitive" } },
      { member: { OR: [
        { firstName: { contains: query.search, mode: "insensitive" } },
        { lastName: { contains: query.search, mode: "insensitive" } },
        { document: { contains: query.search, mode: "insensitive" } }
      ] } }
    ];
  }
  return where;
}

export function buildSavingsVigenciaWhere(role, memberId, currentVigenciaId) {
  if (role !== "SOCIO") return { deletedAt: null };
  return {
    deletedAt: null,
    OR: [
      { id: currentVigenciaId },
      { savings: { some: { memberId, deletedAt: null } } }
    ]
  };
}
