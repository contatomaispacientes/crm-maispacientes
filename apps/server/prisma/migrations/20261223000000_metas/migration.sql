-- Metas e alertas (spec 13): no formato de `prisma migrate diff` + CHECKs, RLS e permissões. Roda
-- como crm_owner. Só cria um enum e duas tabelas novas e acrescenta valores a dois enums: nada
-- destrutivo. Os alertas não têm estado gravado (ADR-029).
-- ALTER TYPE ... ADD VALUE roda na transação da migration (PostgreSQL 12+), mas o valor novo não
-- pode ser usado nela: nada abaixo usa os valores novos de notification_kind e notification_group
-- (o CHECK de notification_preferences.email_disabled só confere repetição).

-- CreateEnum
CREATE TYPE "goal_metric" AS ENUM ('POSTS', 'REACH', 'ENGAGEMENT_RATE', 'FOLLOWER_GROWTH');

-- AlterEnum
ALTER TYPE "notification_kind" ADD VALUE 'NO_POSTS_SCHEDULED';
ALTER TYPE "notification_kind" ADD VALUE 'ENGAGEMENT_DROP';
ALTER TYPE "notification_kind" ADD VALUE 'GOALS_BEHIND';

-- AlterEnum
ALTER TYPE "notification_group" ADD VALUE 'ALERTS';

-- CreateTable
CREATE TABLE "location_goals" (
    "location_id" UUID NOT NULL,
    "metric" "goal_metric" NOT NULL,
    "target" DECIMAL(14,4) NOT NULL,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "location_goals_pkey" PRIMARY KEY ("location_id","metric")
);

-- CreateTable
CREATE TABLE "location_alert_settings" (
    "location_id" UUID NOT NULL,
    "no_posts_enabled" BOOLEAN NOT NULL DEFAULT true,
    "no_posts_days" SMALLINT NOT NULL DEFAULT 5,
    "engagement_drop_enabled" BOOLEAN NOT NULL DEFAULT true,
    "engagement_drop_pct" SMALLINT NOT NULL DEFAULT 30,
    "goals_behind_enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "location_alert_settings_pkey" PRIMARY KEY ("location_id")
);

-- AddForeignKey
ALTER TABLE "location_goals" ADD CONSTRAINT "location_goals_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_goals" ADD CONSTRAINT "location_goals_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_alert_settings" ADD CONSTRAINT "location_alert_settings_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_alert_settings" ADD CONSTRAINT "location_alert_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- Alvo positivo (MTA-01.1); mínimo, máximo e casas de cada indicador ficam no zod (GOAL_LIMITS).
ALTER TABLE "location_goals" ADD CONSTRAINT "location_goals_target_check"
  CHECK ("target" > 0);

-- N de 1 a 14 dias e X de 10 a 90% (MTA-03.1, MTA-03.2, ALERT_LIMITS do shared).
ALTER TABLE "location_alert_settings" ADD CONSTRAINT "location_alert_settings_no_posts_days_check"
  CHECK ("no_posts_days" BETWEEN 1 AND 14);
ALTER TABLE "location_alert_settings" ADD CONSTRAINT "location_alert_settings_engagement_drop_pct_check"
  CHECK ("engagement_drop_pct" BETWEEN 10 AND 90);

-- ───────── Row-Level Security (ADR-002, MTA-04.2) ─────────

ALTER TABLE "location_goals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "location_goals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "location_goals"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "location_alert_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "location_alert_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "location_alert_settings"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system não lê nada das duas tabelas: a
-- varredura dos alertas só lê locations, e a checagem roda no worker com RLS (ADR-029).
REVOKE ALL ON "location_goals", "location_alert_settings" FROM crm_system;
