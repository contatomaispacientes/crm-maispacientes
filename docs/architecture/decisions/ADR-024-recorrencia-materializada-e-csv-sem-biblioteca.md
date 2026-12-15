# ADR-024 — Recorrência materializada com post-modelo oculto; CSV e regra de repetição sem biblioteca

**Status:** Aceito · 14/12/2026 · Spec 06 (aprovada pelo usuário em modo entrega)

## Contexto
A spec 06 traz a recorrência semanal (dias da semana, um horário, data final opcional), o melhor horário e a importação CSV. Há dois caminhos conhecidos para recorrência: guardar só a regra (RRULE) e calcular as ocorrências na leitura, ou criar as ocorrências como posts de verdade. O motor (spec 02, ADR-020) publica a partir de `post_targets` no banco, e o calendário, a busca, as ações em massa e as métricas já trabalham com posts reais.

Para ler a regra e o CSV, as opções eram bibliotecas (`rrule`, `papaparse`/`csv-parse`) ou funções próprias no `packages/shared`, usadas pelo web e pela api.

## Decisão
- **Ocorrências materializadas.** Cada ocorrência é um `post` comum, com `series_id` e `series_occurrence` (o instante previsto), criada até 8 semanas à frente e estendida todo dia pelo scheduler (fila `series`). O motor, o calendário e as métricas não mudam. A unicidade (`series_id`, `series_occurrence`) entre os posts não apagados e que não são modelo garante que dois `materialize` em paralelo não dupliquem (LOP-NF3).
- **Post-modelo oculto.** O conteúdo da série (legenda, comentário, mídia, destinos) fica num post com `is_series_template = true`, destinos sempre `DRAFT`, fora de todas as listas e consultas. "Esta e as próximas" copia a ocorrência para o modelo, apaga as seguintes não enviadas e materializa de novo; ocorrências já enviadas nunca mudam.
- **Regra no fuso da sub-conta.** `post_series` guarda `weekdays` (ISO), `minute_of_day` (horário local) e datas locais; o instante de cada ocorrência sai de `fromZonedParts` (`packages/shared/src/date.ts`), que já trata o horário de verão.
- **Sem bibliotecas novas.** A regra semanal cabe em `recurrence.ts` (dias da semana × horário local, sem RRULE completa); o parser RFC 4180 (aspas, `;`/`,`, BOM, CRLF) cabe em `csv.ts`. Os dois são funções puras testadas no `shared`. A decodificação Windows-1252 usa o `TextDecoder` do navegador.

## Consequências
- Recorrência mensal, vários horários por dia e exceções ficam fora; se entrarem, reavaliar uma biblioteca RRULE em novo ADR.
- Mudar a regra de uma série (dias ou horário) não está no escopo: encerra-se e cria-se outra.
- Os modelos de séries encerradas ficam no banco, ocultos e sem efeito; a limpeza fica para a spec da fila evergreen.
- Toda consulta nova de posts precisa filtrar `is_series_template = false` (seção 3.4 da spec 06).
