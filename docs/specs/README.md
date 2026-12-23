# Specs — índice, status e roadmap

## Como funciona

```
/spec-novo <módulo>        → requirements.md (o quê)     ─┐
/spec-design <módulo>      → design.md (como)             ├─ revisão humana → status "Aprovado"
/spec-tarefas <módulo>     → tasks.md (sequência)        ─┘
/spec-implementar <módulo> → executa a próxima tarefa aberta, com testes
/spec-revisar <módulo>     → confere código × critérios de aceite (rastreabilidade)
/spec-status               → atualiza esta tabela
```

Status de cada arquivo: `Rascunho` → `Em revisão` → `Aprovado` → (`Implementado` no requirements quando todas as tarefas fecharem). Uma spec aprovada que precise mudar volta para `Em revisão` e ganha linha no `Changelog`.

Formato dos requisitos: **EARS** em português.
- Ubíquo: "O sistema DEVE …"
- Evento: "QUANDO <gatilho>, o sistema DEVE …"
- Estado: "ENQUANTO <estado>, o sistema DEVE …"
- Indesejado: "SE <condição de erro>, ENTÃO o sistema DEVE …"
- Opcional: "ONDE <recurso habilitado>, o sistema DEVE …"

IDs: `<PREFIXO>-NN` para a história e `<PREFIXO>-NN.M` para cada critério. Tarefas citam os IDs que cobrem; testes citam o ID no nome (`it('[FND-06.7] usuário da sub-conta A recebe 404 na B')`).

Os cenários Gherkin de `docs/reference/spec-gestao-marketing-crm.md` (seções 10.1.8 e 10.2.7) viram critérios EARS das specs correspondentes.

## Índice

| # | Módulo | Prefixo | requirements | design | tasks | Marco |
| --- | --- | --- | --- | --- | --- | --- |
| 00 | [Fundação](00-fundacao/) | FND | Implementado | Aprovado | Aprovado · 25/25 | M1 |
| 01 | [Conexões com redes sociais](01-conexoes/) | CON | Aprovado | Aprovado | Aprovado · 19/20 | M2 |
| 02 | [Motor de agendamento](02-motor-de-agendamento/) | AGE | Implementado | Aprovado | Aprovado · 18/18 | M3 |
| 03 | [Composer e calendário](03-composer-e-calendario/) | CMP | Aprovado | Aprovado | Aprovado · 18/19 | M4 |
| 04+05 | [Métricas e dashboard](04-metricas-e-dashboard/) (spec enxuta, modo entrega) | MET | Aprovado (spec.md única) | Aprovado | Aprovado · 8/9 | M5 + M6 |
| 06 | [Loop inteligente](06-loop-inteligente/) (spec enxuta, modo entrega: melhor horário, recorrência, CSV) | LOP | Implementado (spec.md única) | Aprovado | Aprovado · 8/8 | M7 |
| 07 | [Relatórios e visão da agência](07-relatorios-e-agencia/) (spec enxuta, modo entrega: visão da agência, CSV, PDF mensal) | REL | Implementado (spec.md única) | Aprovado | Aprovado · 7/7 | M8 |
| 08 | [Aprovação](08-aprovacao/) (spec enxuta, modo entrega: aprovação interna e link do cliente; notificações depois) | APR | Implementado (spec.md única) | Aprovado | Aprovado · 7/7 | M9 |
| 09 | [Notificações](09-notificacoes/) (spec enxuta, modo entrega: sino, e-mail de aprovação, preferências) | NOT | Implementado (spec.md única) | Aprovado | Aprovado · 6/6 | M10 |
| 10 | [Métricas de TikTok e YouTube](10-metricas-tiktok-youtube/) (spec enxuta, modo entrega: coleta das duas redes, quatro redes nas estatísticas, base do engajamento) | MTY | Aprovado (spec.md única) | Aprovado | Aprovado · 6/7 | MVP (O2) |
| 11 | [Filas evergreen](11-filas-evergreen/) (spec enxuta, modo entrega: filas com horários semanais, reciclagem, visão de 4 semanas, reaproveitar na fila) | FIL | Implementado (spec.md única) | Aprovado | Aprovado · 6/6 | M7 (O5) |
| 12 | [Categorias, tags e origem](12-categorias-e-tags/) (spec enxuta, modo entrega: categorias com cor, tags, origem deduzida, filtros, "Desempenho por", CSV e PDF) | CAT | Implementado (spec.md única) | Aprovado | Aprovado · 7/7 | M7 (O5) |
| 13 | [Metas e alertas](13-metas-e-alertas/) (spec enxuta, modo entrega: metas mensais, progresso nas Estatísticas e no PDF, alertas de sem posts, queda de engajamento e metas abaixo do ritmo) | MTA | Implementado (spec.md única) | Aprovado | Aprovado · 6/6 | M8 |
| 14 | [Conector MCP para o Claude](14-conector-mcp/) (spec enxuta, modo entrega: um Claude da agência cria posts e envia mídia em todas as sub-contas, sem aprovar nem publicar na hora) | MCP | Aprovado (spec.md única) | Aprovado | Aprovado · 5/6 | M7 (O5) |
| 15 | [Histórico das redes](15-historico-das-redes/) (spec enxuta, modo entrega: importar posts e métricas de antes da plataforma nas quatro redes, detecção diária de posts nativos, somente leitura no CRM) | HIS | Implementado (spec.md única) | Aprovado | Aprovado · 7/7 | O2 + O5 |
| 16 | [Posts em colaboração](16-posts-em-colaboracao/) (spec enxuta, modo entrega: collab no Instagram com até 3 contas e o andamento dos convites; Facebook condicionado a uma verificação da API) | COL | Implementado (spec.md única) | Aprovado | Aprovado · 6/6 | O1 |

## Roadmap

| Marco | Entrega | Specs | Pronto quando |
| --- | --- | --- | --- |
| **M0** Revisões das plataformas (paralelo, desde já) | Apps e revisões da Meta, TikTok, Google; LinkedIn depois | — | Ver `docs/integrations/revisoes-plataformas.md` |
| **M1** Fundação | Monorepo, tenancy + RLS, auth + TOTP, papéis, mídia, casca do front, infra na VPS | 00 | Login com 2 etapas, duas sub-contas isoladas (suíte de isolamento verde), upload de mídia, deploy na VPS com backup |
| **M2** Conexões | OAuth grant → contas, validade do token, `integration-status`, convite ao cliente (IG + FB primeiro) | 01 | Conta IG/FB de teste conectada numa sub-conta, com banner de reconexão funcionando |
| **M3** Motor de agendamento | Máquina de estados, dispatcher, filas por rede, prepare, idempotência, retries, `on_hold` | 02 | Teste de caos sem duplicidade; p99 ≤ 60 s em carga simulada |
| **M4** Composer + calendário | Composer completo, modal de agendar, Mês/Semana com grade/Dia/Lista, drag-and-drop, filtros na URL, ações em massa | 03 | Um mês de posts agendado e publicado no sandbox |
| **M5** Coleta de métricas | Insights de post e conta, posts nativos, dicionário canônico, rollups, frescor | 04 | Métricas de posts publicados aparecem até T+24h |
| **M6** Dashboard | KPIs, séries, comparação, breakdowns, heatmap, top posts, drawer do post, abas por rede | 05 | Critério de consistência KPI × tabela passa |
| **M7–M9** | Loop inteligente, relatórios, aprovação | 06–08 | — |

**MVP = M1 a M6.**

## Dependências entre specs

```mermaid
flowchart LR
  FND[00 Fundação] --> CON[01 Conexões]
  CON --> AGE[02 Motor]
  AGE --> CMP[03 Composer]
  CON --> MET[04 Métricas]
  AGE --> MET
  MET --> EST[05 Dashboard]
  EST --> LOP[06 Loop]
  CMP --> LOP
  EST --> REL[07 Relatórios]
  CMP --> APR[08 Aprovação]
```
