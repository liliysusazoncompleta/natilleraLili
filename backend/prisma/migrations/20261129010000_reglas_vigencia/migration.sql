CREATE TABLE "reglamento_vigencia" (
  "id" TEXT NOT NULL,
  "vigencia_id" TEXT NOT NULL,
  "titulo" VARCHAR(160) NOT NULL,
  "descripcion" TEXT NOT NULL,
  "estado" TEXT NOT NULL DEFAULT 'BORRADOR',
  "publicada_en" TIMESTAMPTZ(3),
  "creada_por" TEXT NOT NULL,
  "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actualizado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "reglamento_vigencia_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "reglamento_vigencia_vigencia_id_fkey"
    FOREIGN KEY ("vigencia_id") REFERENCES "vigencia"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "reglamento_vigencia_creada_por_fkey"
    FOREIGN KEY ("creada_por") REFERENCES "usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "reglamento_vigencia_vigencia_id_key" ON "reglamento_vigencia"("vigencia_id");
CREATE INDEX "reglamento_vigencia_estado_publicada_en_idx" ON "reglamento_vigencia"("estado", "publicada_en");

CREATE TABLE "version_reglamento" (
  "id" TEXT NOT NULL,
  "reglamento_id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "titulo" TEXT NOT NULL,
  "descripcion" TEXT NOT NULL,
  "nombre_archivo" TEXT NOT NULL,
  "ruta_archivo" TEXT NOT NULL,
  "tamano_archivo" INTEGER NOT NULL,
  "huella_sha256" TEXT NOT NULL,
  "cargado_por" TEXT NOT NULL,
  "publicada_en" TIMESTAMPTZ(3),
  "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "version_reglamento_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "version_reglamento_reglamento_id_fkey"
    FOREIGN KEY ("reglamento_id") REFERENCES "reglamento_vigencia"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "version_reglamento_cargado_por_fkey"
    FOREIGN KEY ("cargado_por") REFERENCES "usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "version_reglamento_reglamento_id_version_key" ON "version_reglamento"("reglamento_id", "version");
CREATE INDEX "version_reglamento_reglamento_id_creado_en_idx" ON "version_reglamento"("reglamento_id", "creado_en");

CREATE TABLE "contacto_consulta_reglamento" (
  "id" TEXT NOT NULL,
  "reglamento_id" TEXT NOT NULL,
  "usuario_id" TEXT NOT NULL,
  "tipo_contacto" TEXT NOT NULL,
  "cargo" VARCHAR(120) NOT NULL,
  "telefono" VARCHAR(40) NOT NULL,
  "ciudad" VARCHAR(100) NOT NULL,
  "departamento" VARCHAR(100) NOT NULL,
  "horario" VARCHAR(160) NOT NULL,
  "observaciones" VARCHAR(2000),
  "activo" BOOLEAN NOT NULL DEFAULT TRUE,
  "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actualizado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contacto_consulta_reglamento_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contacto_consulta_reglamento_tipo_check" CHECK ("tipo_contacto" IN ('PRINCIPAL', 'SECUNDARIO', 'TEMPORAL')),
  CONSTRAINT "contacto_consulta_reglamento_reglamento_id_fkey"
    FOREIGN KEY ("reglamento_id") REFERENCES "reglamento_vigencia"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "contacto_consulta_reglamento_usuario_id_fkey"
    FOREIGN KEY ("usuario_id") REFERENCES "usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "contacto_consulta_reglamento_reglamento_id_usuario_id_key" ON "contacto_consulta_reglamento"("reglamento_id", "usuario_id");
CREATE INDEX "contacto_consulta_reglamento_reglamento_id_activo_idx" ON "contacto_consulta_reglamento"("reglamento_id", "activo");

CREATE TABLE "historial_reglamento" (
  "id" TEXT NOT NULL,
  "reglamento_id" TEXT NOT NULL,
  "usuario_id" TEXT,
  "accion" TEXT NOT NULL,
  "resumen" TEXT NOT NULL,
  "datos" JSONB,
  "creado_en" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "historial_reglamento_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "historial_reglamento_reglamento_id_fkey"
    FOREIGN KEY ("reglamento_id") REFERENCES "reglamento_vigencia"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "historial_reglamento_usuario_id_fkey"
    FOREIGN KEY ("usuario_id") REFERENCES "usuario"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "historial_reglamento_reglamento_id_creado_en_idx" ON "historial_reglamento"("reglamento_id", "creado_en");
