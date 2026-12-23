-- Posts em colaboração (spec 16): no formato de `prisma migrate diff` + CHECK, RLS e permissões.
-- Roda como crm_owner. Só cria um enum e uma tabela nova: nada destrutivo. Antes de publicar, os
-- colaboradores vivem só em post_targets.options.collaborators; esta tabela guarda o status de cada
-- convite lido depois da publicação (COL-03.1). O índice parcial do filtro "Em colaboração" fica
-- para quando a medição pedir (seção 3.2 da spec).

-- CreateEnum
CREATE TYPE "collab_invite_status" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "post_collaborators" (
    "target_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "status" "collab_invite_status" NOT NULL,
    "checked_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "post_collaborators_pkey" PRIMARY KEY ("target_id","username")
);

-- AddForeignKey
ALTER TABLE "post_collaborators" ADD CONSTRAINT "post_collaborators_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_collaborators" ADD CONSTRAINT "post_collaborators_target_id_location_id_fkey" FOREIGN KEY ("target_id", "location_id") REFERENCES "post_targets"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- @ do Instagram (COL-01.2): 1 a 30 caracteres, só letras minúsculas, números, ponto e
-- sublinhado, sem ponto no início ou no fim nem ponto duplo. O "@" já chega retirado.
ALTER TABLE "post_collaborators" ADD CONSTRAINT "post_collaborators_username_check"
  CHECK ("username" ~ '^[a-z0-9._]{1,30}$'
    AND left("username", 1) <> '.'
    AND right("username", 1) <> '.'
    AND strpos("username", '..') = 0);

-- ───────── Row-Level Security (ADR-002, COL-06.3) ─────────

ALTER TABLE "post_collaborators" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_collaborators" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_collaborators"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system não lê nada: a leitura dos convites
-- roda no worker, junto da coleta, com RLS (seção 3.3 da spec).
REVOKE ALL ON "post_collaborators" FROM crm_system;
