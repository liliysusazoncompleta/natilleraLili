ALTER TABLE "liquidacion"
  ADD COLUMN "ganancia_total" DECIMAL(14,2),
  ADD COLUMN "descuentos_totales_aplicados" DECIMAL(14,2),
  ADD COLUMN "total_pendiente_por_pagar" DECIMAL(14,2);

UPDATE "liquidacion"
SET
  "ganancia_total" = "ganancia_actividades" + "ganancia_prestamos" + "ganancia_rifas" + "comision_administrativa",
  "descuentos_totales_aplicados" = "deudas_descontadas";
