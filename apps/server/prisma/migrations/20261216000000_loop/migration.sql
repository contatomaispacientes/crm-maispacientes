-- Loop inteligente (spec 06): gerado por `prisma migrate diff` + CHECKs, índices parciais, RLS e
-- permissões. Roda como crm_owner. Só cria tipos, tabelas e índices novos e acrescenta colunas
-- anuláveis ou com padrão em posts: nada destrutivo.
-- A FK posts.series_id → post_series é ON DELETE SET NULL ("series_id"): só a coluna da série é
-- anulada (o Prisma não expressa a lista de colunas; no schema ela aparece como NoAction).

-- CreateEnum
CREATE TYPE "post_import_mode" AS ENUM ('DRAFTS', 'SCHEDULE_READY');

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "import_id" UUID,
ADD COLUMN     "is_series_template" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "series_id" UUID,
ADD COLUMN     "series_occurrence" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "post_series" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "template_post_id" UUID NOT NULL,
    "weekdays" SMALLINT[],
    "minute_of_day" SMALLINT NOT NULL,
    "starts_on" DATE NOT NULL,
    "until_on" DATE,
    "materialized_until" DATE NOT NULL,
    "ended_at" TIMESTAMPTZ,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "post_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_imports" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "mode" "post_import_mode" NOT NULL,
    "row_count" INTEGER NOT NULL,
    "created_count" INTEGER NOT NULL,
    "scheduled_count" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "undone_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "post_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "post_series_template_post_id_key" ON "post_series"("template_post_id");

-- CreateIndex
CREATE UNIQUE INDEX "post_series_id_location_id_key" ON "post_series"("id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "post_series_template_post_id_location_id_key" ON "post_series"("template_post_id", "location_id");

-- CreateIndex
CREATE INDEX "post_imports_location_id_created_at_idx" ON "post_imports"("location_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "post_imports_id_location_id_key" ON "post_imports"("id", "location_id");

-- CreateIndex
CREATE INDEX "posts_import_id_idx" ON "posts"("import_id");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_series_id_location_id_fkey" FOREIGN KEY ("series_id", "location_id") REFERENCES "post_series"("id", "location_id") ON DELETE SET NULL ("series_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_import_id_location_id_fkey" FOREIGN KEY ("import_id", "location_id") REFERENCES "post_imports"("id", "location_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_series" ADD CONSTRAINT "post_series_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_series" ADD CONSTRAINT "post_series_template_post_id_location_id_fkey" FOREIGN KEY ("template_post_id", "location_id") REFERENCES "posts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_series" ADD CONSTRAINT "post_series_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_imports" ADD CONSTRAINT "post_imports_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_imports" ADD CONSTRAINT "post_imports_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- Dias ISO 1 a 7, de 1 a 7 itens, sem repetição (LOP-02.1). CHECK não aceita subconsulta: a
-- conferência fica numa função imutável.
CREATE FUNCTION "post_series_weekdays_valid"(days SMALLINT[]) RETURNS BOOLEAN
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$
    SELECT cardinality(days) BETWEEN 1 AND 7
       AND days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[]
       AND (SELECT count(DISTINCT d) FROM unnest(days) AS d) = cardinality(days)
  $$;

ALTER TABLE "post_series" ADD CONSTRAINT "post_series_weekdays_check"
  CHECK ("weekdays" IS NOT NULL AND "post_series_weekdays_valid"("weekdays"));
ALTER TABLE "post_series" ADD CONSTRAINT "post_series_minute_of_day_check"
  CHECK ("minute_of_day" BETWEEN 0 AND 1439);
ALTER TABLE "post_series" ADD CONSTRAINT "post_series_until_on_check"
  CHECK ("until_on" IS NULL OR "until_on" >= "starts_on");
ALTER TABLE "post_imports" ADD CONSTRAINT "post_imports_file_name_check"
  CHECK (char_length("file_name") BETWEEN 1 AND 200);
ALTER TABLE "post_imports" ADD CONSTRAINT "post_imports_counts_check"
  CHECK ("row_count" >= 0 AND "created_count" >= 0 AND "scheduled_count" >= 0);
-- Uma ocorrência por série e instante entre os posts vivos (LOP-02.2, LOP-NF3).
CREATE UNIQUE INDEX "posts_series_id_series_occurrence_key"
  ON "posts" ("series_id", "series_occurrence")
  WHERE "deleted_at" IS NULL AND NOT "is_series_template";

-- Séries a estender pela varredura do scheduler (LOP-02.2).
CREATE INDEX "post_series_active_materialized_until_idx"
  ON "post_series" ("materialized_until") WHERE "ended_at" IS NULL;

-- ───────── Row-Level Security (ADR-002, LOP-05.2) ─────────

ALTER TABLE "post_series" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_series" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_series"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "post_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_imports"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system (varredura de séries) lê só ids e
-- datas de post_series; nada de post_imports. As colunas novas de posts ficam fora: o crm_system
-- já só tem grants por coluna nessa tabela.
REVOKE SELECT ON "post_series", "post_imports" FROM crm_system;
GRANT SELECT ("id", "location_id", "materialized_until", "until_on", "ended_at")
  ON "post_series" TO crm_system;
