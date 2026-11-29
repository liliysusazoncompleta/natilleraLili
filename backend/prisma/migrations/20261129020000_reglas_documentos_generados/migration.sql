ALTER TABLE "reglamento_vigencia"
  ADD COLUMN "contenido" TEXT NOT NULL DEFAULT '';

ALTER TABLE "version_reglamento"
  ADD COLUMN "contenido" TEXT NOT NULL DEFAULT '',
  ALTER COLUMN "ruta_archivo" DROP NOT NULL,
  ALTER COLUMN "tamano_archivo" DROP NOT NULL;
