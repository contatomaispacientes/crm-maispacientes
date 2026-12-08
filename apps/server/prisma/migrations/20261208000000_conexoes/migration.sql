-- Tabelas da spec 01 (gerado por `prisma migrate diff`) + restrições, RLS e permissões.
-- Roda como crm_owner (trava na primeira migration). Só cria objetos novos: nada destrutivo.

-- CreateEnum
CREATE TYPE "social_platform" AS ENUM ('FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'YOUTUBE');

-- CreateEnum
CREATE TYPE "social_auth_provider" AS ENUM ('META_FACEBOOK', 'META_INSTAGRAM', 'TIKTOK', 'GOOGLE');

-- CreateEnum
CREATE TYPE "social_account_type" AS ENUM ('FACEBOOK_PAGE', 'INSTAGRAM_BUSINESS', 'INSTAGRAM_CREATOR', 'TIKTOK_PROFILE', 'YOUTUBE_CHANNEL');

-- CreateEnum
CREATE TYPE "social_account_status" AS ENUM ('ACTIVE', 'NEEDS_REAUTH', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "social_grant_status" AS ENUM ('PENDING', 'ACTIVE');

-- CreateEnum
CREATE TYPE "social_reauth_reason" AS ENUM ('TOKEN_REVOKED', 'TOKEN_EXPIRED', 'PASSWORD_CHANGED', 'PERMISSION_REMOVED', 'ACCOUNT_UNAVAILABLE', 'AUTH_ERROR');

-- CreateEnum
CREATE TYPE "social_notice_kind" AS ENUM ('EXPIRY_7D', 'EXPIRY_1D', 'NEEDS_REAUTH');

-- CreateTable
CREATE TABLE "social_grants" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "auth_provider" "social_auth_provider" NOT NULL,
    "external_user_id" TEXT NOT NULL,
    "status" "social_grant_status" NOT NULL,
    "access_token_enc" TEXT NOT NULL,
    "refresh_token_enc" TEXT,
    "access_expires_at" TIMESTAMPTZ,
    "refresh_expires_at" TIMESTAMPTZ,
    "reauth_at" TIMESTAMPTZ,
    "scopes" TEXT[],
    "pending_candidates_enc" TEXT,
    "pending_expires_at" TIMESTAMPTZ,
    "created_by_user_id" UUID,
    "invite_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "social_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "grant_id" UUID,
    "platform" "social_platform" NOT NULL,
    "auth_provider" "social_auth_provider" NOT NULL,
    "type" "social_account_type" NOT NULL,
    "external_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "username" TEXT,
    "avatar_key" TEXT,
    "access_token_enc" TEXT,
    "status" "social_account_status" NOT NULL,
    "status_reason" "social_reauth_reason",
    "status_changed_at" TIMESTAMPTZ NOT NULL,
    "notice_cycle" INTEGER NOT NULL DEFAULT 0,
    "connected_at" TIMESTAMPTZ NOT NULL,
    "connected_by_user_id" UUID,
    "connected_via_invite_id" UUID,
    "disconnected_at" TIMESTAMPTZ,
    "last_checked_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_account_claims" (
    "agency_id" UUID NOT NULL,
    "platform" "social_platform" NOT NULL,
    "external_id" TEXT NOT NULL,
    "location_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_account_claims_pkey" PRIMARY KEY ("agency_id","platform","external_id")
);

-- CreateTable
CREATE TABLE "social_connect_invites" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "platforms" "social_platform"[],
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "revoked_by" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_connect_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_account_notices" (
    "account_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "kind" "social_notice_kind" NOT NULL,
    "cycle" INTEGER NOT NULL,
    "sent_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_account_notices_pkey" PRIMARY KEY ("account_id","kind","cycle")
);

-- CreateIndex
CREATE INDEX "social_grants_status_pending_expires_at_idx" ON "social_grants"("status", "pending_expires_at");

-- CreateIndex
CREATE INDEX "social_grants_access_expires_at_idx" ON "social_grants"("access_expires_at");

-- CreateIndex
CREATE INDEX "social_grants_reauth_at_idx" ON "social_grants"("reauth_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_grants_id_location_id_key" ON "social_grants"("id", "location_id");

-- CreateIndex
CREATE INDEX "social_accounts_location_id_status_idx" ON "social_accounts"("location_id", "status");

-- CreateIndex
CREATE INDEX "social_accounts_grant_id_idx" ON "social_accounts"("grant_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_id_location_id_key" ON "social_accounts"("id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_location_id_platform_external_id_key" ON "social_accounts"("location_id", "platform", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_account_claims_account_id_key" ON "social_account_claims"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_connect_invites_token_hash_key" ON "social_connect_invites"("token_hash");

-- CreateIndex
CREATE INDEX "social_connect_invites_location_id_created_at_idx" ON "social_connect_invites"("location_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "social_connect_invites_id_location_id_key" ON "social_connect_invites"("id", "location_id");

-- AddForeignKey
ALTER TABLE "social_grants" ADD CONSTRAINT "social_grants_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_grants" ADD CONSTRAINT "social_grants_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_grants" ADD CONSTRAINT "social_grants_invite_id_location_id_fkey" FOREIGN KEY ("invite_id", "location_id") REFERENCES "social_connect_invites"("id", "location_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_grant_id_location_id_fkey" FOREIGN KEY ("grant_id", "location_id") REFERENCES "social_grants"("id", "location_id") ON DELETE SET NULL ("grant_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_connected_by_user_id_fkey" FOREIGN KEY ("connected_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_connected_via_invite_id_location_id_fkey" FOREIGN KEY ("connected_via_invite_id", "location_id") REFERENCES "social_connect_invites"("id", "location_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_account_claims" ADD CONSTRAINT "social_account_claims_location_id_agency_id_fkey" FOREIGN KEY ("location_id", "agency_id") REFERENCES "locations"("id", "agency_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_account_claims" ADD CONSTRAINT "social_account_claims_account_id_location_id_fkey" FOREIGN KEY ("account_id", "location_id") REFERENCES "social_accounts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_connect_invites" ADD CONSTRAINT "social_connect_invites_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_connect_invites" ADD CONSTRAINT "social_connect_invites_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_connect_invites" ADD CONSTRAINT "social_connect_invites_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_account_notices" ADD CONSTRAINT "social_account_notices_account_id_location_id_fkey" FOREIGN KEY ("account_id", "location_id") REFERENCES "social_accounts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- Um grant ativo por sub-conta, provedor e usuário da rede; pendentes podem repetir.
CREATE UNIQUE INDEX "social_grants_active_user_key"
  ON "social_grants" ("location_id", "auth_provider", "external_user_id")
  WHERE "status" = 'ACTIVE';

-- O grant nasce de uma pessoa logada ou de um convite, nunca dos dois nem de nenhum.
ALTER TABLE "social_grants" ADD CONSTRAINT "social_grants_one_actor_check"
  CHECK (num_nonnulls("created_by_user_id", "invite_id") = 1);

ALTER TABLE "social_connect_invites" ADD CONSTRAINT "social_connect_invites_platforms_check"
  CHECK ("platforms" IS NOT NULL AND cardinality("platforms") >= 1);

-- ───────── Row-Level Security (ADR-002, CON-11.4) ─────────

-- Classe Tenant
ALTER TABLE "social_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_grants"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "social_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_accounts"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "social_connect_invites" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_connect_invites" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_connect_invites"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "social_account_notices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_account_notices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "social_account_notices"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- Classe Agência: a unicidade da conta externa precisa ser vista por todas as sub-contas (CON-03).
ALTER TABLE "social_account_claims" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "social_account_claims" FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_isolation ON "social_account_claims"
  USING ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid)
  WITH CHECK ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app já recebe DML pelos privilégios padrão. O padrão também daria ao crm_system a leitura
-- das tabelas inteiras: aqui ele fica só com as colunas das varreduras do scheduler, sem tokens.
REVOKE SELECT ON "social_grants", "social_accounts", "social_account_claims",
  "social_connect_invites", "social_account_notices" FROM crm_system;
GRANT SELECT ("id", "location_id", "auth_provider", "status", "access_expires_at",
  "refresh_expires_at", "reauth_at", "pending_expires_at") ON "social_grants" TO crm_system;
GRANT SELECT ("id", "location_id", "status", "grant_id") ON "social_accounts" TO crm_system;
