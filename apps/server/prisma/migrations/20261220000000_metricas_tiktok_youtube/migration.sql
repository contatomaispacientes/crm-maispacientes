-- Spec 10 (Métricas de TikTok e YouTube), tarefa 1: o sweep passa a cobrir as quatro redes
-- (MTY-03.1). Só troca o predicado do índice parcial; nenhum dado muda, nada de RLS nem grant
-- novo (`crm_system` já lê `platform` e `published_at` desde 20261215000000_metricas).

DROP INDEX IF EXISTS "post_targets_metrics_published_at_idx";

-- Destinos publicados recentes das redes com coleta de métricas, para o sweep (MET-01.1, MTY-01.1).
CREATE INDEX "post_targets_metrics_published_at_idx"
  ON "post_targets" ("published_at")
  WHERE "status" = 'PUBLISHED' AND "platform" IN ('INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE');
