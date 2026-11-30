# Visão do produto — crmsociais

> Status: **Aprovado** · 30/11/2026 · Referência completa: `docs/reference/spec-gestao-marketing-crm.md`

## O que é

Plataforma da agência Mais Pacientes para **agendar posts e acompanhar estatísticas** das redes sociais dos clientes (médicos e clínicas). Cada cliente é uma **sub-conta** isolada. A referência de mercado é o Social Planner do CRM Macro (white-label do HighLevel). O objetivo é cobrir o que a agência usa dele e corrigir as lacunas observadas (seções 10.1.2 e 10.2.2 da referência).

## Para quem

| Persona | Papel no sistema | O que faz |
| --- | --- | --- |
| Dono da agência | `OWNER` | Tudo, incluindo usuários e sub-contas |
| Coordenação | `ADMIN` | Gerencia sub-contas e usuários, opera todas as sub-contas |
| Social media | `MEMBER` + `MANAGER` na sub-conta | Conecta redes, agenda, publica, aprova |
| Redator / designer | `MEMBER` + `EDITOR` na sub-conta | Cria rascunhos, sobe mídia, envia para aprovação |
| Analista / leitura | `MEMBER` + `VIEWER` na sub-conta | Lê calendário e estatísticas |
| Cliente (médico) | sem login | Aprova posts por link público com expiração (spec de aprovação) |

## Objetivos

- **O1 — Publicar no horário, sem duplicar.** ≥ 99,5% dos posts publicados com atraso p99 ≤ 60 s. Nenhum post publicado duas vezes.
- **O2 — Estatísticas confiáveis.** Números consistentes entre KPIs, tabelas e ranking, métricas específicas de cada rede e o horário da última sincronização sempre visível.
- **O3 — Operar muitos clientes com segurança.** Isolamento total entre sub-contas (RLS no banco), papéis por sub-conta e visão consolidada da agência.
- **O4 — Conexões sempre saudáveis.** Validade do token visível, reconexão proativa e convite para o cliente conectar as próprias contas.
- **O5 — Loop inteligente.** As métricas alimentam o "melhor horário", as filas evergreen e os relatórios mensais enviados ao cliente.

## Redes

- **MVP:** Instagram, Facebook, TikTok, YouTube.
- **Depois do MVP:** LinkedIn, Google Business Profile.
- **Avaliar:** Pinterest, Threads, Bluesky.

As revisões das plataformas (Fase 0) correm em paralelo desde o início: `docs/integrations/revisoes-plataformas.md`.

## Fora de escopo (até nova decisão)

- E-mail marketing, snippets, temporizadores, trigger links, affiliate manager, gerenciador de anúncios.
- Venda como SaaS: signup público, planos, cobrança, white-label e domínio próprio por agência. O modelo de dados já tem `agency` para permitir isso depois.
- Inbox de DMs, app mobile, i18n além de pt-BR.

## Definição de pronto do MVP

A agência conecta Instagram, Facebook, TikTok e YouTube de um cliente, agenda um mês de conteúdo pelo calendário (incluindo recorrências), ≥ 99,5% dos posts saem no horário, e o dashboard mostra métricas consistentes por rede e por post, com comparação de período e "atualizado há X min".
