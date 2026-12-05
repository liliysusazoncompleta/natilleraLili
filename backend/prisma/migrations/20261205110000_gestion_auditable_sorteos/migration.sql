ALTER TABLE "vigencia"
  ADD COLUMN "permitir_multiples_ganadores_rifa" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "rifa_mensual"
  ADD COLUMN "metodo_comparacion" TEXT,
  ADD COLUMN "regla_seleccion" TEXT,
  ADD COLUMN "cantidad_coincidencias" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cantidad_ganadores" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "motivo_correccion" TEXT,
  ADD COLUMN "comentarios_correccion" TEXT;

ALTER TABLE "socio"
  ADD COLUMN "numero_rifa_registrado_en" TIMESTAMPTZ(3);

UPDATE "socio"
SET "numero_rifa_registrado_en" = "fecha_ingreso"
WHERE "numero_rifa" IS NOT NULL;

ALTER TABLE "socio"
  DROP CONSTRAINT "socio_numero_rifa_formato_check",
  ADD CONSTRAINT "socio_numero_rifa_formato_check"
    CHECK ("numero_rifa" IS NULL OR "numero_rifa" ~ '^[0-9]{2,4}$');
