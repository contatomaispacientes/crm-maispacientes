-- Aprovação (spec 08): gerado por `prisma migrate diff` + CHECKs, índice parcial, RLS e permissões.
-- Roda como crm_owner. Só cria tipos, tabelas e índices novos, acrescenta colunas com padrão ou
-- anuláveis e um valor novo em post_hold_reason: nada destrutivo.
-- ALTER TYPE ... ADD VALUE roda na transação da migration (PostgreSQL 12+), mas o valor novo não
-- pode ser usado nela: nada abaixo usa 'APPROVAL_PENDING'.

-- CreateEnum
CREATE TYPE "approval_mode" AS ENUM ('NONE', 'INTERNAL', 'CLIENT', 'INTERNAL_AND_CLIENT');

-- CreateEnum
CREATE TYPE "approval_status" AS ENUM ('NONE', 'PENDING_INTERNAL', 'PENDING_CLIENT', 'CHANGES_REQUESTED', 'APPROVED');

-- CreateEnum
CREATE TYPE "approval_action" AS ENUM ('SUBMIT', 'APPROVE', 'REQUEST_CHANGES', 'SEND_TO_CLIENT', 'CLIENT_APPROVE', 'CLIENT_REQUEST_CHANGES', 'AUTO_APPROVE', 'RESET');

-- AlterEnum
ALTER TYPE "post_hold_reason" ADD VALUE 'APPROVAL_PENDING';

-- AlterTable
ALTER TABLE "locations" ADD COLUMN     "approval_mode" "approval_mode" NOT NULL DEFAULT 'NONE';

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "approval_status" "approval_status" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "approved_version" INTEGER;

-- CreateTable
CREATE TABLE "post_approval_events" (
    "id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "action" "approval_action" NOT NULL,
    "from_status" "approval_status" NOT NULL,
    "to_status" "approval_status" NOT NULL,
    "post_version" INTEGER NOT NULL,
    "user_id" UUID,
    "link_id" UUID,
    "comment" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "post_approval_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_links" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "token_hint" TEXT NOT NULL,
    "client_name" TEXT,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "revoked_by" UUID,
    "last_viewed_at" TIMESTAMPTZ,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "post_approval_events_post_id_created_at_idx" ON "post_approval_events"("post_id", "created_at");

-- CreateIndex
CREATE INDEX "post_approval_events_link_id_idx" ON "post_approval_events"("link_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_links_token_hash_key" ON "approval_links"("token_hash");

-- CreateIndex
CREATE INDEX "approval_links_location_id_created_at_idx" ON "approval_links"("location_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "approval_links_id_location_id_key" ON "approval_links"("id", "location_id");

-- AddForeignKey
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_post_id_location_id_fkey" FOREIGN KEY ("post_id", "location_id") REFERENCES "posts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_link_id_location_id_fkey" FOREIGN KEY ("link_id", "location_id") REFERENCES "approval_links"("id", "location_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ───────── Além do que o Prisma expressa ─────────

-- Comentário até 2.000 caracteres e obrigatório (não vazio) nos pedidos de ajuste (APR-02.2,
-- APR-03.5); versão positiva; o link só nas ações do cliente, que não têm usuário (APR-06.4).
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_comment_check"
  CHECK ("comment" IS NULL OR char_length("comment") <= 2000);
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_comment_required_check"
  CHECK ("action" NOT IN ('REQUEST_CHANGES', 'CLIENT_REQUEST_CHANGES')
         OR ("comment" IS NOT NULL AND char_length(btrim("comment")) > 0));
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_post_version_check"
  CHECK ("post_version" >= 1);
ALTER TABLE "post_approval_events" ADD CONSTRAINT "post_approval_events_client_check"
  CHECK (("action" IN ('CLIENT_APPROVE', 'CLIENT_REQUEST_CHANGES')) = ("link_id" IS NOT NULL)
         AND ("link_id" IS NULL OR "user_id" IS NULL));
-- Nome do cliente até 120, dica de 4 caracteres, período de 1 a 62 dias locais (APR-03.1).
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_client_name_check"
  CHECK ("client_name" IS NULL OR char_length("client_name") BETWEEN 1 AND 120);
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_token_hint_check"
  CHECK (char_length("token_hint") = 4);
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_period_check"
  CHECK ("to_date" - "from_date" BETWEEN 0 AND 61);
ALTER TABLE "posts" ADD CONSTRAINT "posts_approved_version_check"
  CHECK ("approved_version" IS NULL OR "approved_version" >= 1);
-- Selos e filtro "Aguardando aprovação"/"Ajuste pedido" (APR-02.5): só os posts com aprovação.
CREATE INDEX "posts_location_id_approval_status_idx"
  ON "posts" ("location_id", "approval_status")
  WHERE "approval_status" <> 'NONE' AND "deleted_at" IS NULL;

-- ───────── Row-Level Security (ADR-002, APR-06.2) ─────────

ALTER TABLE "post_approval_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_approval_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_approval_events"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "approval_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "approval_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "approval_links"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system não lê nada novo: a trava fica no
-- worker, com RLS (seção 3.3). As colunas novas de posts ficam fora (o crm_system só tem grants por
-- coluna nessa tabela); locations segue legível inteira pelo privilégio padrão da fundação.
REVOKE SELECT ON "post_approval_events", "approval_links" FROM crm_system;
