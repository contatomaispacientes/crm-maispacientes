-- Tabelas da spec 02 (gerado por `prisma migrate diff`) + índices parciais, restrições, RLS,
-- gatilho de agregação e permissões. Roda como crm_owner. Só cria objetos novos: nada destrutivo.

-- CreateEnum
CREATE TYPE "post_status" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIALLY_FAILED', 'FAILED', 'ON_HOLD', 'CANCELED');

-- CreateEnum
CREATE TYPE "post_target_status" AS ENUM ('DRAFT', 'SCHEDULED', 'QUEUED', 'PUBLISHING', 'RETRYING', 'PUBLISHED', 'FAILED', 'ON_HOLD', 'CANCELED');

-- CreateEnum
CREATE TYPE "post_format" AS ENUM ('PHOTO', 'CAROUSEL', 'REEL', 'TEXT', 'LINK', 'VIDEO');

-- CreateEnum
CREATE TYPE "post_failure_reason" AS ENUM ('VALIDATION_FAILED', 'CONTENT_REJECTED', 'MEDIA_REJECTED', 'PLATFORM_UNAVAILABLE', 'PUBLISH_UNCONFIRMED');

-- CreateEnum
CREATE TYPE "post_hold_reason" AS ENUM ('ACCOUNT_NEEDS_REAUTH', 'ACCOUNT_DISCONNECTED', 'OVERDUE');

-- CreateTable
CREATE TABLE "posts" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "caption" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "post_status" NOT NULL DEFAULT 'DRAFT',
    "scheduled_at" TIMESTAMPTZ,
    "created_by" UUID NOT NULL,
    "updated_by" UUID,
    "deleted_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_media" (
    "post_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "post_media_pkey" PRIMARY KEY ("post_id","position")
);

-- CreateTable
CREATE TABLE "post_targets" (
    "id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "platform" "social_platform" NOT NULL,
    "format" "post_format" NOT NULL,
    "caption_override" TEXT,
    "options" JSONB NOT NULL DEFAULT '{}',
    "status" "post_target_status" NOT NULL DEFAULT 'DRAFT',
    "status_changed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "run_at" TIMESTAMPTZ,
    "next_attempt_at" TIMESTAMPTZ,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "auto_retries" INTEGER NOT NULL DEFAULT 0,
    "queued_at" TIMESTAMPTZ,
    "started_at" TIMESTAMPTZ,
    "send_started_at" TIMESTAMPTZ,
    "published_at" TIMESTAMPTZ,
    "lease_until" TIMESTAMPTZ,
    "prepared_version" INTEGER,
    "publish_state_enc" TEXT,
    "external_id" TEXT,
    "permalink" TEXT,
    "failure_reason" "post_failure_reason",
    "failure_message" TEXT,
    "hold_reason" "post_hold_reason",
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "post_targets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "posts_location_id_status_idx" ON "posts"("location_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "posts_id_location_id_key" ON "posts"("id", "location_id");

-- CreateIndex
CREATE INDEX "post_media_asset_id_idx" ON "post_media"("asset_id");

-- CreateIndex
CREATE INDEX "post_targets_account_id_status_idx" ON "post_targets"("account_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "post_targets_post_id_account_id_key" ON "post_targets"("post_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "assets_id_location_id_key" ON "assets"("id", "location_id");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_post_id_location_id_fkey" FOREIGN KEY ("post_id", "location_id") REFERENCES "posts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_asset_id_location_id_fkey" FOREIGN KEY ("asset_id", "location_id") REFERENCES "assets"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_targets" ADD CONSTRAINT "post_targets_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_targets" ADD CONSTRAINT "post_targets_post_id_location_id_fkey" FOREIGN KEY ("post_id", "location_id") REFERENCES "posts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_targets" ADD CONSTRAINT "post_targets_account_id_location_id_fkey" FOREIGN KEY ("account_id", "location_id") REFERENCES "social_accounts"("id", "location_id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ───────── Além do que o Prisma expressa ─────────

-- Listas do calendário: só posts não apagados.
CREATE INDEX "posts_location_id_scheduled_at_idx"
  ON "posts" ("location_id", "scheduled_at") WHERE "deleted_at" IS NULL;

-- Varreduras do dispatcher e do scheduler, uma por estado.
CREATE INDEX "post_targets_scheduled_run_at_idx" ON "post_targets" ("run_at") WHERE "status" = 'SCHEDULED';
CREATE INDEX "post_targets_retrying_next_attempt_at_idx" ON "post_targets" ("next_attempt_at") WHERE "status" = 'RETRYING';
CREATE INDEX "post_targets_publishing_lease_until_idx" ON "post_targets" ("lease_until") WHERE "status" = 'PUBLISHING';
CREATE INDEX "post_targets_queued_queued_at_idx" ON "post_targets" ("queued_at") WHERE "status" = 'QUEUED';

ALTER TABLE "posts" ADD CONSTRAINT "posts_caption_length_check" CHECK (char_length("caption") <= 65000);
ALTER TABLE "posts" ADD CONSTRAINT "posts_version_check" CHECK ("version" >= 1);
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_position_check" CHECK ("position" BETWEEN 0 AND 9);
ALTER TABLE "post_targets" ADD CONSTRAINT "post_targets_auto_retries_check" CHECK ("auto_retries" BETWEEN 0 AND 5);
ALTER TABLE "post_targets" ADD CONSTRAINT "post_targets_attempt_check" CHECK ("attempt" >= 0);

-- ───────── Status e horário do post, derivados dos destinos (AGE-01.5) ─────────
-- Mesma regra de aggregatePostStatus (packages/shared/src/posts.ts); o teste compara os dois.
-- Roda com os privilégios de quem mudou o destino (crm_app), então o RLS continua valendo.
-- Trava a linha do post antes de agregar: dois destinos do mesmo post mudados em transações
-- concorrentes agregam em série, e a segunda já enxerga a mudança da primeira. Quem mexer em
-- post e destinos na mesma transação trava o post primeiro; quem trava o destino antes (o
-- dispatcher) pode, raramente, receber deadlock_detected de um post editado ao mesmo tempo.
CREATE FUNCTION "post_targets_refresh_post"() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  pid uuid;
  agg record;
  new_status "post_status";
BEGIN
  IF TG_OP = 'DELETE' THEN
    pid := OLD."post_id";
  ELSE
    pid := NEW."post_id";
  END IF;

  PERFORM 1 FROM "posts" WHERE "id" = pid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL; -- post apagado em cascata
  END IF;

  SELECT count(*) AS total,
         count(*) FILTER (WHERE "status" <> 'CANCELED') AS live,
         coalesce(bool_or("status" = 'DRAFT'), false) AS any_draft,
         coalesce(bool_or("status" IN ('QUEUED', 'PUBLISHING', 'RETRYING')), false) AS any_in_flight,
         coalesce(bool_or("status" = 'ON_HOLD'), false) AS any_hold,
         coalesce(bool_or("status" = 'SCHEDULED'), false) AS any_scheduled,
         coalesce(bool_and("status" = 'PUBLISHED') FILTER (WHERE "status" <> 'CANCELED'), false) AS all_published,
         coalesce(bool_and("status" = 'FAILED') FILTER (WHERE "status" <> 'CANCELED'), false) AS all_failed,
         min("run_at") FILTER (WHERE "status" <> 'CANCELED') AS next_run
    INTO agg
    FROM "post_targets"
   WHERE "post_id" = pid;

  new_status := CASE
    WHEN agg.total = 0 THEN 'DRAFT'
    WHEN agg.live = 0 THEN 'CANCELED'
    WHEN agg.any_draft THEN 'DRAFT'
    WHEN agg.any_in_flight THEN 'PUBLISHING'
    WHEN agg.any_hold THEN 'ON_HOLD'
    WHEN agg.any_scheduled THEN 'SCHEDULED'
    WHEN agg.all_published THEN 'PUBLISHED'
    WHEN agg.all_failed THEN 'FAILED'
    ELSE 'PARTIALLY_FAILED'
  END;

  UPDATE "posts"
     SET "status" = new_status, "scheduled_at" = agg.next_run
   WHERE "id" = pid
     AND ("status" IS DISTINCT FROM new_status OR "scheduled_at" IS DISTINCT FROM agg.next_run);

  RETURN NULL;
END;
$$;

CREATE TRIGGER "post_targets_refresh_post"
  AFTER INSERT OR UPDATE OF "status", "run_at" OR DELETE ON "post_targets"
  FOR EACH ROW EXECUTE FUNCTION "post_targets_refresh_post"();

-- ───────── Row-Level Security (ADR-002, AGE-NF7) ─────────

ALTER TABLE "posts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "posts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "posts"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "post_media" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_media" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_media"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "post_targets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_targets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_targets"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system fica só com as colunas que o
-- dispatcher e as varreduras usam: nada de legenda, opções ou estado do envio.
REVOKE SELECT ON "posts", "post_media", "post_targets" FROM crm_system;
GRANT SELECT ("id", "location_id", "account_id", "platform", "status", "run_at", "next_attempt_at",
  "queued_at", "lease_until", "prepared_version") ON "post_targets" TO crm_system;
GRANT SELECT ("id", "version") ON "posts" TO crm_system;
