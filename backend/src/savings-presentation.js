export function presentSavings(role, savings, visibleSavings = savings) {
  return visibleSavings.map((saving, index) => {
    const presented = {
      ...saving,
      vigenciaYear: savings[index]?.vigencia?.year ?? null
    };
    if (role === "SOCIO") {
      delete presented.vigenciaId;
      delete presented.vigencia;
    }
    return presented;
  });
}
