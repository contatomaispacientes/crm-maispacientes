-- Filas evergreen (spec 11): gerado por `prisma migrate diff` + CHECKs, únicos por expressão e
-- parciais, RLS e permissões. Roda como crm_owner. Só cria tabelas, índices e uma função novas e
-- acrescenta colunas anuláveis em posts: nada destrutivo.
-- As FKs posts.queue_id → content_queues e posts.queue_item_id → content_queue_items são
-- ON DELETE SET NULL por coluna: só a coluna da fila é anulada (o Prisma não expressa a lista de
-- colunas; no schema elas aparecem como NoAction).

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "queue_id" UUID,
ADD COLUMN     "queue_item_id" UUID,
ADD COLUMN     "queue_slot_at" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "content_queues" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slots" INTEGER[],
    "recycle" BOOLEAN NOT NULL DEFAULT true,
    "min_repeat_days" SMALLINT NOT NULL DEFAULT 30,
    "prioritize_new" BOOLEAN NOT NULL DEFAULT true,
    "paused_at" TIMESTAMPTZ,
    "filled_at" TIMESTAMPTZ,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "content_queues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_queue_items" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "queue_id" UUID NOT NULL,
    "template_post_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "content_queue_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "content_queues_location_id_created_at_idx" ON "content_queues"("location_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "content_queues_id_location_id_key" ON "content_queues"("id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "content_queue_items_template_post_id_key" ON "content_queue_items"("template_post_id");

-- CreateIndex
CREATE INDEX "content_queue_items_queue_id_position_idx" ON "content_queue_items"("queue_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "content_queue_items_id_location_id_key" ON "content_queue_items"("id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "content_queue_items_template_post_id_location_id_key" ON "content_queue_items"("template_post_id", "location_id");

-- CreateIndex
CREATE INDEX "posts_queue_item_id_queue_slot_at_idx" ON "posts"("queue_item_id", "queue_slot_at");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_queue_id_location_id_fkey" FOREIGN KEY ("queue_id", "location_id") REFERENCES "content_queues"("id", "location_id") ON DELETE SET NULL ("queue_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_queue_item_id_location_id_fkey" FOREIGN KEY ("queue_item_id", "location_id") REFERENCES "content_queue_items"("id", "location_id") ON DELETE SET NULL ("queue_item_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_queues" ADD CONSTRAINT "content_queues_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_queues" ADD CONSTRAINT "content_queues_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_queue_items" ADD CONSTRAINT "content_queue_items_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_queue_items" ADD CONSTRAINT "content_queue_items_queue_id_location_id_fkey" FOREIGN KEY ("queue_id", "location_id") REFERENCES "content_queues"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_queue_items" ADD CONSTRAINT "content_queue_items_template_post_id_location_id_fkey" FOREIGN KEY ("template_post_id", "location_id") REFERENCES "posts"("id", "location_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_queue_items" ADD CONSTRAINT "content_queue_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────── Além do que o Prisma expressa ─────────

-- Minutos da semana local de 0 a 10079, de 1 a 28 itens, sem repetição nem nulos, uma dimensão
-- (FIL-01.1). CHECK não aceita subconsulta: a conferência fica numa função imutável.
CREATE FUNCTION "queue_slots_valid"(slots INTEGER[]) RETURNS BOOLEAN
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$
    SELECT cardinality(slots) BETWEEN 1 AND 28
       AND array_ndims(slots) = 1
       AND (SELECT count(DISTINCT s) FROM unnest(slots) AS s) = cardinality(slots)
       AND NOT EXISTS (SELECT 1 FROM unnest(slots) AS s WHERE s IS NULL OR s NOT BETWEEN 0 AND 10079)
  $$;

ALTER TABLE "content_queues" ADD CONSTRAINT "content_queues_slots_check"
  CHECK ("slots" IS NOT NULL AND "queue_slots_valid"("slots"));
ALTER TABLE "content_queues" ADD CONSTRAINT "content_queues_name_check"
  CHECK (char_length("name") BETWEEN 1 AND 60);
ALTER TABLE "content_queues" ADD CONSTRAINT "content_queues_min_repeat_days_check"
  CHECK ("min_repeat_days" BETWEEN 7 AND 365);
ALTER TABLE "content_queue_items" ADD CONSTRAINT "content_queue_items_position_check"
  CHECK ("position" >= 0);

-- Nome único na sub-conta, sem diferenciar maiúsculas (FIL-01.3, QUEUE_NAME_TAKEN).
CREATE UNIQUE INDEX "content_queues_location_id_lower_name_key"
  ON "content_queues" ("location_id", lower("name"));

-- Um post por fila e horário, apagado ou não: o horário pulado fica reservado (FIL-03.8) e dois
-- preenchimentos em paralelo não duplicam (FIL-NF2). O replanejamento libera o horário gravando
-- queue_slot_at = NULL no post que retira.
CREATE UNIQUE INDEX "posts_queue_id_queue_slot_at_key"
  ON "posts" ("queue_id", "queue_slot_at")
  WHERE "queue_id" IS NOT NULL AND "queue_slot_at" IS NOT NULL;

-- ───────── Row-Level Security (ADR-002, FIL-05.2) ─────────

ALTER TABLE "content_queues" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_queues" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_queues"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "content_queue_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "content_queue_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "content_queue_items"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system (varredura das filas) lê só ids,
-- pausa e último preenchimento de content_queues; nada de content_queue_items. As colunas novas
-- de posts ficam fora: o crm_system já só tem grants por coluna nessa tabela.
REVOKE SELECT ON "content_queues", "content_queue_items" FROM crm_system;
GRANT SELECT ("id", "location_id", "paused_at", "filled_at") ON "content_queues" TO crm_system;
