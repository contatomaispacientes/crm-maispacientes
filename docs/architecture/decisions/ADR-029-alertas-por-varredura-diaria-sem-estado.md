# ADR-029 — Alertas por varredura diária no fuso da sub-conta, sem estado gravado, com dedupe por período

**Status:** Aceito · 17/12/2026 · Spec 13 (aprovada pelo usuário em modo entrega)

## Contexto
A spec 13 traz três alertas para a equipe: "Sem posts agendados" (checado todo dia, avisado no máximo uma vez por semana), "Queda de engajamento" (no dia 8, uma vez por mês) e "Metas abaixo do ritmo" (no dia 20, uma vez por mês). Havia três perguntas:

1. Disparar por evento (ex.: ao cancelar o último post agendado) ou por varredura periódica.
2. Em que hora e fuso checar.
3. Como impedir o aviso repetido: guardar o estado de cada alerta (ex.: `last_sent_at`, "aberto/fechado") numa tabela ou deduzir do que já existe.

## Decisão
- **Varredura de hora em hora no `scheduler`, checagem às 09:00 locais.** O `alerts-sweep.ts` (módulo `scheduling`, cliente de sistema) roda de hora em hora com marca `alertsSweepKey(hour)` no Redis por 3 h, como o `reports-sweep.ts`; lê só `locations` (`id`, `agency_id`, `timezone`, `status`) das sub-contas `ACTIVE`, em lotes de 500, e enfileira `ALERTS_CHECK_JOB` `{ agencyId, locationId, localDate }` para as que estão às 9 h no próprio fuso, com `jobId` `alerts-<locationId>-<localDate>` (a mesma sub-conta não entra duas vezes no mesmo dia).
- **A checagem é do `worker`, no contexto do tenant e com RLS.** O job lê `location_alert_settings` (sem linha = `ALERT_DEFAULTS`), confere "Sem posts agendados" todo dia, "Queda de engajamento" no dia 8 e "Metas abaixo do ritmo" no dia 20, com as regras puras do `packages/shared` (`goalProgress`, `engagementDropOf`, `ENGAGEMENT_DROP_MIN_POSTS`) e os números do `MetricsService` (os mesmos dos KPIs). O `crm_system` não lê nada das tabelas novas.
- **Nenhum estado de alerta gravado.** A repetição é contida pela `dedupe_key` da notificação (único `user_id`, `dedupe_key` da spec 09), montada com o período: `no-posts:<locationId>:<semana ISO local>` (`isoWeekKey`), `engagement-drop:<locationId>:<AAAA-MM>` e `goals-behind:<locationId>:<AAAA-MM>`. O `NotificationsService.notify` já ignora a chave repetida por pessoa.
- **Destinatários e e-mail como nas aprovações:** MANAGERs da sub-conta, OWNER e ADMIN; o e-mail sai pelo `notification-email` e respeita o grupo novo `ALERTS` das preferências.
- **Sem dependências novas.**

## Consequências
- Um alerta resolvido e reaberto dentro do mesmo período (ex.: a agenda esvazia de novo na mesma semana) não avisa outra vez; é o combinado ("no máximo uma vez por semana/mês").
- Quem entra na sub-conta depois do aviso recebe o alerta na próxima checagem do mesmo período (a chave é por pessoa); quem já recebeu, não.
- Duas varreduras na mesma hora (reinício do scheduler) não duplicam: a marca no Redis segura a varredura, o `jobId` segura o job e a `dedupe_key` segura a notificação (MTA-NF2).
- Mudar o fuso da sub-conta pode antecipar ou atrasar a checagem do dia, mas não duplica o aviso do período.
- A falta de histórico vale também para as metas: o mês passado é avaliado com as metas atuais (decisão 4 da spec).
- **Revisão (17/12/2026, tarefa 6 da spec 13):** a varredura enfileira o job do dia de toda sub-conta que já passou das 9 h locais (não só a que está às 9 h): a hora das 9 h sem varredura (deploy, troca de líder) ou um fuso de meia hora não perdem o dia, e o `jobId` do dia (concluído guardado 2 dias) segura a repetição. O job propaga a falha ao gravar o sino (`notifyOrThrow`) para as tentativas rodarem; a `dedupe_key` torna a repetição segura. Decisão do dono (17/12/2026): a queda de engajamento passa do dia 1 para o dia 8 (`ENGAGEMENT_DROP_DAY`), com os posts do fim do mês fechado já em T+7d; o mês avaliado continua o anterior ao do job e a `dedupe_key` não muda.
