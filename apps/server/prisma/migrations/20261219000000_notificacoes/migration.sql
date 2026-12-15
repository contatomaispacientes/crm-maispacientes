-- Notificações (spec 09): enums, duas tabelas da classe Agência, índices, CHECK, RLS e permissões.
-- Roda como crm_owner. Só cria tipos, funções, tabelas e índices novos: nada destrutivo.

-- CreateEnum
CREATE TYPE "notification_kind" AS ENUM ('APPROVAL_REQUESTED', 'APPROVAL_APPROVED', 'APPROVAL_CHANGES_REQUESTED', 'CLIENT_APPROVED', 'CLIENT_CHANGES_REQUESTED', 'APPROVAL_HELD', 'POST_FAILED', 'ACCOUNT_NEEDS_REAUTH', 'ACCOUNT_EXPIRING', 'INVITE_ACCOUNTS_CONNECTED', 'REPORT_FAILED');

-- CreateEnum
CREATE TYPE "notification_group" AS ENUM ('APPROVAL', 'PUBLISHING', 'CONNECTIONS', 'REPORTS');

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "agency_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "kind" "notification_kind" NOT NULL,
    "data" JSONB NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "user_id" UUID NOT NULL,
    "agency_id" UUID NOT NULL,
    "email_disabled" "notification_group"[] DEFAULT ARRAY[]::"notification_group"[],
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "notifications_user_id_created_at_idx" ON "notifications"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_created_at_idx" ON "notifications"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_user_id_dedupe_key_key" ON "notifications"("user_id", "dedupe_key");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_location_id_agency_id_fkey" FOREIGN KEY ("location_id", "agency_id") REFERENCES "locations"("id", "agency_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ───────── Além do que o Prisma expressa ─────────

-- Contagem das não lidas da pessoa (NOT-01.1, NOT-NF1): só as linhas sem read_at entram no índice.
CREATE INDEX "notifications_user_id_unread_idx" ON "notifications" ("user_id") WHERE "read_at" IS NULL;

-- Grupos sem repetição (NOT-04.1). CHECK não aceita subconsulta: a conferência fica numa função
-- imutável, como em post_series_weekdays_valid. A lista nunca é nula (o Prisma não marca listas
-- como NOT NULL; o CHECK faz o papel).
CREATE FUNCTION "notification_groups_distinct"(groups "notification_group"[]) RETURNS BOOLEAN
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$
    SELECT (SELECT count(DISTINCT g) FROM unnest(groups) AS g) = cardinality(groups)
  $$;

ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_email_disabled_check"
  CHECK ("email_disabled" IS NOT NULL AND "notification_groups_distinct"("email_disabled"));

-- ───────── Row-Level Security (ADR-002, NOT-05.2) ─────────
-- Classe Agência: a política filtra a agência; a pessoa (user_id) é filtrada pelo service, como em
-- users (NOT-05.1).

ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_isolation ON "notifications"
  USING ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid)
  WITH CHECK ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid);

ALTER TABLE "notification_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_preferences" FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_isolation ON "notification_preferences"
  USING ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid)
  WITH CHECK ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system não lê nada daqui: a limpeza de 90 dias
-- roda no worker, por agência, com RLS (seção 3.4); o scheduler só lê agencies.id, que já é
-- legível pelo crm_system (privilégio padrão da fundação).
REVOKE SELECT ON "notifications", "notification_preferences" FROM crm_system;
