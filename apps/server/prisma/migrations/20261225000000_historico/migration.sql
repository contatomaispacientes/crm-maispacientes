-- Histórico das redes (spec 15): no formato de `prisma migrate diff` + índices parciais, CHECKs,
-- RLS e permissões. Roda como crm_owner. Cria um enum e uma tabela, acrescenta um valor a
-- metric_stage, colunas com padrão a posts, assets e metric_syncs, e um índice único em
-- post_targets (antes conferido: se houver duplicado, a migration falha sem apagar nada). Nada
-- destrutivo. O post nativo é um post comum com a marca `native` (ADR-031).
-- ALTER TYPE ... ADD VALUE roda na transação da migration (PostgreSQL 12+), mas o valor novo não
-- pode ser usado nela: nada abaixo usa metric_stage 'IMPORT'.

-- CreateEnum
CREATE TYPE "history_import_status" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'PARTIAL', 'FAILED', 'CANCELED');

-- AlterEnum
ALTER TYPE "metric_stage" ADD VALUE 'IMPORT';

-- AlterTable
ALTER TABLE "assets" ADD COLUMN     "imported" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "metric_syncs" ADD COLUMN     "native_seen_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "native" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "history_imports" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "status" "history_import_status" NOT NULL DEFAULT 'QUEUED',
    "since" DATE NOT NULL,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "cursor" TEXT,
    "posts_found" INTEGER NOT NULL DEFAULT 0,
    "posts_imported" INTEGER NOT NULL DEFAULT 0,
    "posts_skipped" INTEGER NOT NULL DEFAULT 0,
    "days_imported" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "failure_message" TEXT,
    "requested_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ,
    "finished_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "history_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "history_imports_location_id_created_at_idx" ON "history_imports"("location_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "history_imports_account_id_idx" ON "history_imports"("account_id");

-- AddForeignKey
ALTER TABLE "history_imports" ADD CONSTRAINT "history_imports_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "history_imports" ADD CONSTRAINT "history_imports_account_id_location_id_fkey" FOREIGN KEY ("account_id", "location_id") REFERENCES "social_accounts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "history_imports" ADD CONSTRAINT "history_imports_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- Uma importação ativa por conta (HIS-01.4): a segunda recebe a violação de unicidade, que o
-- service traduz.
CREATE UNIQUE INDEX "history_imports_account_active_key" ON "history_imports"("account_id")
  WHERE "status" IN ('QUEUED', 'RUNNING');

-- Contadores não negativos e tentativas de 0 a 5.
ALTER TABLE "history_imports" ADD CONSTRAINT "history_imports_counts_check"
  CHECK ("posts_found" >= 0 AND "posts_imported" >= 0 AND "posts_skipped" >= 0 AND "days_imported" >= 0);
ALTER TABLE "history_imports" ADD CONSTRAINT "history_imports_attempts_check"
  CHECK ("attempts" BETWEEN 0 AND 5);

-- Post nativo (ADR-031): nunca é de série, fila, importação CSV nem post-modelo.
ALTER TABLE "posts" ADD CONSTRAINT "posts_native_check"
  CHECK (NOT "native" OR ("series_id" IS NULL AND "queue_id" IS NULL AND "import_id" IS NULL
    AND NOT "is_series_template"));

-- Um post da rede entra uma vez por conta (HIS-02.2, HIS-NF2). Antes de criar o índice, confere se
-- já há duplicados; se houver, falha com uma mensagem clara e não apaga nada.
DO $$
DECLARE
  duplicates int;
BEGIN
  SELECT count(*) INTO duplicates FROM (
    SELECT 1 FROM "post_targets"
     WHERE "external_id" IS NOT NULL
     GROUP BY "account_id", "external_id"
    HAVING count(*) > 1
  ) d;
  IF duplicates > 0 THEN
    RAISE EXCEPTION 'post_targets tem % par(es) (account_id, external_id) duplicado(s): resolva antes de criar post_targets_account_external_key (spec 15, HIS-02.2). Nada foi apagado.', duplicates;
  END IF;
END
$$;

CREATE UNIQUE INDEX "post_targets_account_external_key" ON "post_targets"("account_id", "external_id")
  WHERE "external_id" IS NOT NULL;

-- ───────── Row-Level Security (ADR-002, HIS-05.2) ─────────

ALTER TABLE "history_imports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "history_imports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "history_imports"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão (tabela e colunas novas). O crm_system (retomada das
-- importações paradas, HIS-NF2, HIS-05.3) lê só ids, situação e horário; nada de cursor, contadores
-- nem mensagens. As colunas novas de posts, post_targets e metric_syncs ficam fora: o crm_system só
-- tem grants por coluna nessas tabelas. assets segue legível inteira pelo privilégio padrão.
REVOKE ALL ON "history_imports" FROM crm_system;
GRANT SELECT ("id", "location_id", "status", "updated_at") ON "history_imports" TO crm_system;
