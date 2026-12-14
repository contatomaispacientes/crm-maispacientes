-- Composer e calendário (spec 03): gerado por `prisma migrate diff` + extensão, CHECKs, índices
-- parciais e trigram, RLS, permissões e o preenchimento de search_text. Roda como crm_owner.
-- Só acrescenta colunas anuláveis ou com padrão e objetos novos: nada destrutivo.

-- Busca na legenda sem maiúsculas nem acentos (CMP-03.2). Extensão "trusted": o dono do banco instala.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateEnum
CREATE TYPE "post_comment_status" AS ENUM ('PENDING', 'SENDING', 'RETRYING', 'PUBLISHED', 'FAILED');

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "first_comment" TEXT,
ADD COLUMN     "planned_at" TIMESTAMPTZ,
ADD COLUMN     "search_text" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "post_targets" ADD COLUMN     "first_comment_override" TEXT;

-- CreateTable
CREATE TABLE "post_comments" (
    "target_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "platform" "social_platform" NOT NULL,
    "status" "post_comment_status" NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "auto_retries" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ,
    "lease_until" TIMESTAMPTZ,
    "send_started_at" TIMESTAMPTZ,
    "external_id" TEXT,
    "permalink" TEXT,
    "failure_message" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "post_comments_pkey" PRIMARY KEY ("target_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "post_comments_target_id_location_id_key" ON "post_comments"("target_id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "post_targets_id_location_id_key" ON "post_targets"("id", "location_id");

-- AddForeignKey
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_target_id_location_id_fkey" FOREIGN KEY ("target_id", "location_id") REFERENCES "post_targets"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

ALTER TABLE "posts" ADD CONSTRAINT "posts_first_comment_length_check"
  CHECK (char_length("first_comment") <= 8000);
ALTER TABLE "post_targets" ADD CONSTRAINT "post_targets_first_comment_override_length_check"
  CHECK (char_length("first_comment_override") <= 8000);
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_platform_check"
  CHECK ("platform" IN ('INSTAGRAM', 'FACEBOOK'));
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_auto_retries_check"
  CHECK ("auto_retries" BETWEEN 0 AND 5);
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_attempt_check" CHECK ("attempt" >= 0);

-- Rascunhos no calendário pelo dia pretendido (CMP-01, CMP-NF1).
CREATE INDEX "posts_location_id_planned_at_idx"
  ON "posts" ("location_id", "planned_at") WHERE "scheduled_at" IS NULL AND "deleted_at" IS NULL;

-- Busca por trecho (LIKE '%termo%') em search_text (CMP-03.2).
CREATE INDEX "posts_search_text_trgm_idx" ON "posts" USING gin ("search_text" gin_trgm_ops);

-- Varreduras do dispatcher para o comentário, uma por estado (CMP-11.3).
CREATE INDEX "post_comments_due_next_attempt_at_idx"
  ON "post_comments" ("next_attempt_at") WHERE "status" IN ('PENDING', 'RETRYING');
CREATE INDEX "post_comments_sending_lease_until_idx"
  ON "post_comments" ("lease_until") WHERE "status" = 'SENDING';

-- Posts que já existem: search_text = legenda e ajustes, em minúsculas e sem acentos. O service
-- grava normalizeSearch (NFD sem marcas) dali em diante; aqui, sem unaccent, a troca cobre as
-- letras acentuadas do português e do espanhol (antes do lower, que no locale C só trata ASCII).
UPDATE "posts" p
   SET "search_text" = lower(translate(
         concat_ws(E'\n', p."caption", (
           SELECT string_agg(t."caption_override", E'\n' ORDER BY t."created_at")
             FROM "post_targets" t
            WHERE t."post_id" = p."id" AND t."caption_override" IS NOT NULL)),
         'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ',
         'AAAAAEEEEIIIIOOOOOUUUUCNaaaaaeeeeiiiiooooouuuucn'));

-- ───────── Row-Level Security (ADR-002, CMP-NF4) ─────────

ALTER TABLE "post_comments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_comments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_comments"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system lê só o que o dispatcher usa para
-- achar comentários vencidos e prazos vencidos (CMP-NF6). As colunas novas de posts e
-- post_targets ficam fora: o crm_system já só tem grants por coluna nessas tabelas.
REVOKE SELECT ON "post_comments" FROM crm_system;
GRANT SELECT ("target_id", "location_id", "platform", "status", "next_attempt_at", "lease_until")
  ON "post_comments" TO crm_system;
