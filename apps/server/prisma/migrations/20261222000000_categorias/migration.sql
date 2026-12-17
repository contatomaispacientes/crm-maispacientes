-- Categorias, tags e origem (spec 12): no formato de `prisma migrate diff` + CHECKs, RLS e
-- permissões. Roda como crm_owner. Só cria um enum, tabelas e índices novos e acrescenta uma coluna
-- anulável em posts: nada destrutivo. A origem do post não é gravada (ADR-028).
-- A FK posts.category_id → post_categories é ON DELETE SET NULL por coluna: só a categoria é
-- anulada (CAT-01.3). O Prisma não expressa a lista de colunas; no schema ela aparece como NoAction.

-- CreateEnum
CREATE TYPE "category_color" AS ENUM ('SLATE', 'RED', 'ORANGE', 'AMBER', 'GREEN', 'TEAL', 'BLUE', 'PURPLE');

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "category_id" UUID;

-- CreateTable
CREATE TABLE "post_categories" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "color" "category_color" NOT NULL,
    "archived_at" TIMESTAMPTZ,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "post_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_tags" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "post_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_tag_links" (
    "post_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,

    CONSTRAINT "post_tag_links_pkey" PRIMARY KEY ("post_id","tag_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "post_categories_id_location_id_key" ON "post_categories"("id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "post_categories_location_id_name_key_key" ON "post_categories"("location_id", "name_key");

-- CreateIndex
CREATE UNIQUE INDEX "post_tags_id_location_id_key" ON "post_tags"("id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "post_tags_location_id_name_key_key" ON "post_tags"("location_id", "name_key");

-- CreateIndex
CREATE INDEX "post_tag_links_tag_id_idx" ON "post_tag_links"("tag_id");

-- CreateIndex
CREATE INDEX "posts_location_id_category_id_idx" ON "posts"("location_id", "category_id");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_category_id_location_id_fkey" FOREIGN KEY ("category_id", "location_id") REFERENCES "post_categories"("id", "location_id") ON DELETE SET NULL ("category_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_categories" ADD CONSTRAINT "post_categories_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_categories" ADD CONSTRAINT "post_categories_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_tag_links" ADD CONSTRAINT "post_tag_links_post_id_location_id_fkey" FOREIGN KEY ("post_id", "location_id") REFERENCES "posts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_tag_links" ADD CONSTRAINT "post_tag_links_tag_id_location_id_fkey" FOREIGN KEY ("tag_id", "location_id") REFERENCES "post_tags"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_tag_links" ADD CONSTRAINT "post_tag_links_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- Nomes de 1 a 40 caracteres (CAT-01.1, CAT-02.1); tag sem `#` no início. A chave (labelKey do
-- shared) é gravada pelo service e não pode ser vazia.
ALTER TABLE "post_categories" ADD CONSTRAINT "post_categories_name_check"
  CHECK (char_length("name") BETWEEN 1 AND 40);
ALTER TABLE "post_categories" ADD CONSTRAINT "post_categories_name_key_check"
  CHECK ("name_key" <> '');
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_name_check"
  CHECK (char_length("name") BETWEEN 1 AND 40 AND left("name", 1) <> '#');
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_name_key_check"
  CHECK ("name_key" <> '');

-- ───────── Row-Level Security (ADR-002, CAT-06.2) ─────────

ALTER TABLE "post_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_categories" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_categories"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "post_tags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_tags" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_tags"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "post_tag_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "post_tag_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "post_tag_links"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system não lê nada das três tabelas; a coluna
-- nova de posts fica fora porque o crm_system só tem grants por coluna nessa tabela.
REVOKE ALL ON "post_categories", "post_tags", "post_tag_links" FROM crm_system;
