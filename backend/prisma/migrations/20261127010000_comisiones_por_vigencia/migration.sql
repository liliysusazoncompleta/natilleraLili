ALTER TABLE "vigencia"
  ADD COLUMN "comision_actividades_pct" DECIMAL(5,2) NOT NULL DEFAULT 3,
  ADD COLUMN "comision_prestamos_pct" DECIMAL(5,2) NOT NULL DEFAULT 3,
  ADD COLUMN "comision_rifas_pct" DECIMAL(5,2) NOT NULL DEFAULT 3,
  ADD CONSTRAINT "vigencia_comision_actividades_pct_check" CHECK ("comision_actividades_pct" BETWEEN 0 AND 100),
  ADD CONSTRAINT "vigencia_comision_prestamos_pct_check" CHECK ("comision_prestamos_pct" BETWEEN 0 AND 100),
  ADD CONSTRAINT "vigencia_comision_rifas_pct_check" CHECK ("comision_rifas_pct" BETWEEN 0 AND 100);

ALTER TABLE "rifa_mensual"
  ADD COLUMN "comision_pct" DECIMAL(5,2) NOT NULL DEFAULT 3,
  ADD CONSTRAINT "rifa_mensual_comision_pct_check" CHECK ("comision_pct" BETWEEN 0 AND 100);

ALTER TABLE "liquidacion"
  ADD COLUMN "nota_comision" TEXT;
