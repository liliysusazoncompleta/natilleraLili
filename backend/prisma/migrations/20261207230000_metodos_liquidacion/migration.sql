ALTER TABLE "vigencia"
  ADD COLUMN IF NOT EXISTS "configuracion_distribucion" JSONB;

ALTER TABLE "liquidacion"
  ADD COLUMN IF NOT EXISTS "configuracion_distribucion" JSONB,
  ADD COLUMN IF NOT EXISTS "detalle_distribucion" JSONB,
  ADD COLUMN IF NOT EXISTS "calculada_en" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "calculada_por" TEXT;