-- Relatórios (spec 07): gerado por `prisma migrate diff` + CHECKs, único parcial, RLS e permissões.
-- Roda como crm_owner. Só cria tipos, tabelas e índices novos: nada destrutivo.

-- CreateEnum
CREATE TYPE "report_delivery_status" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "report_delivery_kind" AS ENUM ('AUTO', 'MANUAL');

-- CreateTable
CREATE TABLE "report_settings" (
    "location_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "recipients" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "report_settings_pkey" PRIMARY KEY ("location_id")
);

-- CreateTable
CREATE TABLE "report_deliveries" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "kind" "report_delivery_kind" NOT NULL,
    "status" "report_delivery_status" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "recipients_count" INTEGER NOT NULL,
    "sent_at" TIMESTAMPTZ,
    "failed_at" TIMESTAMPTZ,
    "requested_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "report_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "report_deliveries_location_id_created_at_idx" ON "report_deliveries"("location_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "report_settings" ADD CONSTRAINT "report_settings_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_settings" ADD CONSTRAINT "report_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ───────── Além do que o Prisma expressa ─────────

-- De 0 a 5 destinos; ligado, ao menos 1 (REL-04.1). A lista nunca é nula (o Prisma não marca
-- listas como NOT NULL; o CHECK faz o papel). text[] em minúsculas no lugar de citext[]: o driver
-- pg não converte arrays de citext (o OID do tipo é da extensão) e o Prisma recebe o texto cru; com
-- tudo em minúsculas (o zod já normaliza), comparar sem diferenciar maiúsculas é comparar igual.
ALTER TABLE "report_settings" ADD CONSTRAINT "report_settings_recipients_check"
  CHECK ("recipients" IS NOT NULL AND cardinality("recipients") BETWEEN 0 AND 5
         AND (NOT "enabled" OR cardinality("recipients") >= 1));
ALTER TABLE "report_settings" ADD CONSTRAINT "report_settings_recipients_lower_check"
  CHECK (lower("recipients"::TEXT) = "recipients"::TEXT);
-- Tentativas de 0 a 3 (REL-04.3), contagem de destinos não negativa, mês pelo dia 1 e quem pediu
-- só em envio manual.
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_attempts_check"
  CHECK ("attempts" BETWEEN 0 AND 3);
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_recipients_count_check"
  CHECK ("recipients_count" >= 0);
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_month_check"
  CHECK (extract(day FROM "month") = 1);
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_requested_by_check"
  CHECK ("kind" = 'MANUAL' OR "requested_by" IS NULL);
-- Um envio automático por sub-conta e mês, mesmo com scheduler ou worker reiniciando (REL-04.2).
CREATE UNIQUE INDEX "report_deliveries_auto_location_id_month_key"
  ON "report_deliveries" ("location_id", "month") WHERE "kind" = 'AUTO';

-- ───────── Row-Level Security (ADR-002, REL-05.2) ─────────

ALTER TABLE "report_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_settings"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

ALTER TABLE "report_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_deliveries"
  USING ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK ("location_id" = nullif(current_setting('app.location_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system (varredura dos envios) lê só se o envio
-- está ligado e quais meses já têm envio; nunca os e-mails nem a situação dos envios. locations já
-- é legível inteira pelo crm_system (privilégio padrão da fundação); o grant por coluna abaixo deixa
-- explícito o que a varredura usa e continua valendo se o grant da tabela um dia for revogado.
REVOKE SELECT ON "report_settings", "report_deliveries" FROM crm_system;
GRANT SELECT ("location_id", "enabled") ON "report_settings" TO crm_system;
GRANT SELECT ("location_id", "month", "kind") ON "report_deliveries" TO crm_system;
GRANT SELECT ("id", "agency_id", "timezone", "status") ON "locations" TO crm_system;
