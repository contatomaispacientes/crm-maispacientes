-- Métricas e dashboard (spec 04): gerado por `prisma migrate diff` + CHECKs, índices parciais,
-- RLS e permissões. Roda como crm_owner. Só cria tipos, tabelas e índices novos: nada destrutivo.

-- CreateEnum
CREATE TYPE "metric_stage" AS ENUM ('T1H', 'T24H', 'T7D');

-- CreateEnum
CREATE TYPE "metric_sync_error" AS ENUM ('PERMISSION_MISSING', 'AUTH', 'TEMPORARY', 'RATE_LIMITED');

-- CreateTable
CREATE TABLE "post_metrics" (
    "target_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "stage" "metric_stage",
    "views" INTEGER,
    "reach" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "collected_at" TIMESTAMPTZ,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ,
    "last_error" "metric_sync_error",
    "done" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "post_metrics_pkey" PRIMARY KEY ("target_id")
);

-- CreateTable
CREATE TABLE "post_metric_snapshots" (
    "target_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "stage" "metric_stage" NOT NULL,
    "collected_at" TIMESTAMPTZ NOT NULL,
    "views" INTEGER,
    "reach" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,

    CONSTRAINT "post_metric_snapshots_pkey" PRIMARY KEY ("target_id","stage")
);

-- CreateTable
CREATE TABLE "account_metrics_daily" (
    "account_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "followers" INTEGER,
    "reach" INTEGER,
    "views" INTEGER,
    "collected_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "account_metrics_daily_pkey" PRIMARY KEY ("account_id","date")
);

-- CreateTable
CREATE TABLE "metric_syncs" (
    "account_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "last_success_at" TIMESTAMPTZ,
    "next_run_at" TIMESTAMPTZ NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "last_error" "metric_sync_error",
    "last_error_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "metric_syncs_pkey" PRIMARY KEY ("account_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "post_metrics_target_id_location_id_key" ON "post_metrics"("target_id", "location_id");

-- CreateIndex
CREATE INDEX "account_metrics_daily_location_id_date_idx" ON "account_metrics_daily"("location_id", "date");

-- CreateIndex
CREATE INDEX "metric_syncs_next_run_at_idx" ON "metric_syncs"("next_run_at");

-- CreateIndex
CREATE UNIQUE INDEX "metric_syncs_account_id_location_id_key" ON "metric_syncs"("account_id", "location_id");

-- AddForeignKey
ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_target_id_location_id_fkey" FOREIGN KEY ("target_id", "location_id") REFERENCES "post_targets"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "post_metric_snapshots_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "post_metric_snapshots_target_id_location_id_fkey" FOREIGN KEY ("target_id", "location_id") REFERENCES "post_targets"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_metrics_daily" ADD CONSTRAINT "account_metrics_daily_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_metrics_daily" ADD CONSTRAINT "account_metrics_daily_account_id_location_id_fkey" FOREIGN KEY ("account_id", "location_id") REFERENCES "social_accounts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "metric_syncs" ADD CONSTRAINT "metric_syncs_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "metric_syncs" ADD CONSTRAINT "metric_syncs_account_id_location_id_fkey" FOREIGN KEY ("account_id", "location_id") REFERENCES "social_accounts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- Contagens nunca negativas; nulo = a rede não oferece a métrica (MET-01.2).
ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_values_check" CHECK (
  "views" >= 0 AND "reach" >= 0 AND "likes" >= 0 AND "comments" >= 0 AND "shares" >= 0 AND "saves" >= 0);
ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_failures_check" CHECK ("failures" BETWEEN 0 AND 5);
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "post_metric_snapshots_values_check" CHECK (
  "views" >= 0 AND "reach" >= 0 AND "likes" >= 0 AND "comments" >= 0 AND "shares" >= 0 AND "saves" >= 0);
ALTER TABLE "account_metrics_daily" ADD CONSTRAINT "account_metrics_daily_values_check" CHECK (
  "followers" >= 0 AND "reach" >= 0 AND "views" >= 0);
ALTER TABLE "metric_syncs" ADD CONSTRAINT "metric_syncs_failures_check" CHECK ("failures" BETWEEN 0 AND 5);

-- Coletas pendentes do sweep (MET-01.4).
CREATE INDEX "post_metrics_pending_next_attempt_at_idx"
  ON "post_metrics" ("next_attempt_at") WHERE "done" = false;

-- Destinos publicados por período no dashboard (MET-04.4, MET-NF1).
CREATE INDEX "post_targets_published_location_id_published_at_idx"
  ON "post_targets" ("location_id", "published_at") WHERE "status" = 'PUBLISHED';

-- Destinos Instagram/Facebook publicados recentes, para o sweep (MET-01.1).
CREATE INDEX "post_targets_metrics_published_at_idx"
  ON "post_targets" ("published_at")
  WHERE "status" = 'PUBLISHED' AND "platform" IN ('INSTAGRAM', 'FACEBOOK');

-- ───────── Row-Level Security (ADR-002, MET-08.2) ─────────

ALTER TABLE "post_metrics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_metrics" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_metrics"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "post_metric_snapshots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_metric_snapshots" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_metric_snapshots"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "account_metrics_daily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "account_metrics_daily" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "account_metrics_daily"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "metric_syncs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "metric_syncs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "metric_syncs"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system (metrics-sweep) lê só ids, marcos e
-- horários; nenhum valor de métrica (MET-NF3). post_targets e social_accounts já só têm grants
-- por coluna: acrescentam-se published_at e platform.
REVOKE SELECT ON "post_metrics", "post_metric_snapshots", "account_metrics_daily", "metric_syncs"
  FROM crm_system;
GRANT SELECT ("target_id", "location_id", "stage", "next_attempt_at", "done")
  ON "post_metrics" TO crm_system;
GRANT SELECT ("account_id", "location_id", "next_run_at") ON "metric_syncs" TO crm_system;
GRANT SELECT ("published_at") ON "post_targets" TO crm_system;
GRANT SELECT ("platform") ON "social_accounts" TO crm_system;
