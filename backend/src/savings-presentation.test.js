import test from "node:test";
import assert from "node:assert/strict";
import { presentSavings } from "./savings-presentation.js";

const record = {
  id: "saving-1",
  vigenciaId: "internal-period-id",
  vigencia: { id: "internal-period-id", year: 2026 },
  amount: "20000.00"
};

test("socio recibe el año y no recibe IDs ni códigos de vigencia", () => {
  const [presented] = presentSavings("SOCIO", [record]);
  assert.equal(presented.vigenciaYear, 2026);
  assert.equal(Object.hasOwn(presented, "vigenciaId"), false);
  assert.equal(Object.hasOwn(presented, "vigencia"), false);
});

test("administrador conserva la relación y también recibe el año de vigencia", () => {
  const [presented] = presentSavings("ADMINISTRADOR", [record]);
  assert.equal(presented.vigenciaYear, 2026);
  assert.equal(presented.vigenciaId, "internal-period-id");
  assert.equal(presented.vigencia.id, "internal-period-id");
});

test("el año se preserva aunque los permisos oculten la relación en el objeto visible", () => {
  const [presented] = presentSavings("SOCIO", [record], [{ id: "saving-1", amount: "20000.00" }]);
  assert.equal(presented.vigenciaYear, 2026);
  assert.equal(presented.amount, "20000.00");
  assert.equal(Object.hasOwn(presented, "vigenciaId"), false);
});
