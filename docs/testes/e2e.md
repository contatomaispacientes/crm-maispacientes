# Testes E2E (Playwright)

> Spec 03, tarefa 18 (CMP-NF1, CMP-NF2, CMP-NF5). Pacote `e2e/` com `@playwright/test`.

## Como rodar

```bash
docker compose -f infra/docker-compose.dev.yml up -d   # Postgres, Redis, RustFS, Mailpit
pnpm install
pnpm -C e2e exec playwright install chromium           # uma vez por máquina
pnpm e2e                                                # ou pnpm test:e2e
```

Relatório HTML em `e2e/playwright-report/` (`pnpm -C e2e exec playwright show-report`); traces das falhas em `e2e/test-results/`.

## O que o `pnpm e2e` faz

1. **global-setup** (`e2e/fixtures/global-setup.ts`): `prisma migrate deploy` no banco de dev e `e2e/fixtures/db-setup.ts` (pelo `tsx` do server, como `crm_app`, com RLS). Cria ou atualiza a **Agência E2E** (separada da agência do seed), as sub-contas "E2E Calendário", "E2E Volume", "E2E Loop", "E2E Aprovação" e "E2E Filas", cinco usuários MEMBER com papel MANAGER (`e2e-manager@e2e.local`, `e2e-perf@e2e.local`, `e2e-loop@e2e.local`, `e2e-approver@e2e.local`, `e2e-filas@e2e.local`), um EDITOR (`e2e-editor@e2e.local`, só na "E2E Aprovação") e um OWNER com 2 etapas (`e2e-owner@e2e.local`; senhas e segredo TOTP em `e2e/fixtures/constants.ts`, só do banco de dev) e contas sociais ACTIVE falsas (as quatro redes na "E2E Calendário", só o Facebook nas outras; sem token). Apaga os posts, as filas e os itens das filas, as importações, os links de aprovação e o envio mensal do relatório das sub-contas E2E, volta o modo de aprovação de todas a "Sem aprovação" (os outros testes assumem o modo `NONE`), apaga as notificações e as preferências de e-mail da Agência E2E (spec 09) e recria a base: 5 posts para o "Adiar", 500 para medir o Mês, 2 agendados no mês seguinte da "E2E Aprovação", que o link leva ao cliente, e 1 agendado daqui a dois meses na mesma sub-conta, para o pedido de ajuste do E2E de notificações.
2. **webServer**: compila e sobe a api em `:3210` com `NODE_ENV=test`, e o web pelo `vite preview` do build em `:4310`, com o proxy de `/api` para essa api. As portas não disputam com o `pnpm dev`. Com `NODE_ENV=test`, todas as redes usam o publisher, os adapters e as métricas **falsos**: nenhum teste chama a API de uma rede. A configuração vem de `apps/server/.env`; sem ele, valem os padrões do Compose de dev.
3. **Testes** (um worker, em série):
   - `approvals.spec.ts` (spec 08, sub-conta "E2E Aprovação"): o MANAGER liga o modo "Interna" nas Configurações; o EDITOR salva um rascunho e o envia para aprovação; o MANAGER aprova no composer e vê o selo "Aprovado" e o histórico (APR-02.2). Depois, no modo "Cliente", o MANAGER cria o link do próximo mês com "Enviar ao cliente os posts do período"; num contexto sem login, a página `/aprovar#<token>` aprova um post e pede ajuste no outro com comentário; no composer do segundo, a equipe vê "Ajuste pedido" e o comentário no histórico (APR-03.5).
   - `calendario.spec.ts`: criar o post clicando num dia do Mês, escolher a conta, escrever a legenda e agendar às 14:30; arrastar o card com o mouse para outro dia (a hora fica) e "Desfazer"; navegar no Mês com as setas e abrir o composer com Enter; abrir o post e ver "Destinos do post"; selecionar 5 posts na Lista e adiar 2 dias; abrir Estatísticas sem erro.
   - `loop.spec.ts` (spec 06, sub-conta "E2E Loop" com o usuário `e2e-loop@e2e.local`): sugestões de melhor horário no modal de agendar e o chip que só preenche dia e hora; "Repetir" em dois dias da semana e as ocorrências do mês seguinte com o ícone "Post recorrente" na Lista e no Mês; CSV separado por `;` em Windows-1252, com uma linha válida e uma com conta inexistente, importado como rascunho, visto no calendário e desfeito. Screenshots em `E2E_SCREENSHOTS` (padrão `e2e/test-results/loop-screenshots/`), só da área visível: o `fullPage` redimensiona a janela e remonta o modal de agendar.
   - `notifications.spec.ts` (spec 09, sub-conta "E2E Aprovação", com o MANAGER `e2e-approver` e o EDITOR `e2e-editor`): no modo "Interna", o MANAGER marca todas como lidas, o EDITOR envia um rascunho para aprovação e o sino do MANAGER passa a mostrar a contagem (sem recarregar: o teste dispara o `visibilitychange`, que faz o sino consultar de novo); ele abre o sino, clica em "E2E editor enviou um post para aprovação", cai no composer do post e a contagem diminui (NOT-02.1, NOT-01.3). No modo "Cliente", cria um link só do mês B; o cliente, sem login, pede ajuste no post; em `/notificacoes?nao-lidas=1` o MANAGER (autor do post e criador do link) vê "<cliente> pediu ajuste num post" com o trecho do comentário e cai no composer com "Ajuste pedido" (NOT-02.3). Em "Minha conta", desliga o e-mail de "Aprovação", recarrega, confere, religa e confere de novo (NOT-04.1). Os e-mails não entram: saem pelo worker, que o E2E não sobe.
   - `queues.spec.ts` (spec 11, sub-conta "E2E Filas" com o usuário `e2e-filas@e2e.local`): cria a fila pelo menu "Filas" com dois horários (terça 10:00 e quinta 15:00) e intervalo mínimo de 7 dias (FIL-01.1); "Adicionar post" abre o composer em modo fila, a legenda e a Página E2E vão para "Adicionar à fila" com a fila já marcada, e o item aparece na tela da fila (FIL-02.1); as próximas 4 semanas mostram de 3 a 5 horários preenchidos com o post "Agendado" no Facebook e os outros como "Vazio: nenhum item disponível" (FIL-03.1, FIL-04.1); a Lista e o Mês mostram o ícone "Post da fila" e o composer do post leva de volta à fila por "Da fila:" (FIL-04.2); pausar tira os horários preenchidos do plano e do calendário, e retomar preenche de novo (FIL-01.4). Screenshots em `E2E_SCREENSHOTS` (padrão `e2e/test-results/queues-screenshots/`), só da área visível.
   - `reports.spec.ts` (spec 07, OWNER `e2e-owner@e2e.local` com 2 etapas; segredo TOTP fixo em `e2e/fixtures/constants.ts`, só do banco de dev, e o código calculado pelo teste): Visão geral da agência com as três sub-contas E2E; "Exportar CSV" nas Estatísticas (BOM, `;` e o cabeçalho de REL-02.1); "Baixar PDF" do relatório mensal (arquivo começa com `%PDF-`); ligar o envio automático com um e-mail, conferir depois de recarregar e desligar de novo.
   - `desempenho.spec.ts` (CMP-NF1): 10 aberturas completas do Mês com 500 posts (mais uma de aquecimento, fora da conta), cada uma num cliente novo; falha se o p95 passar de 1,5 s. O resultado sai no terminal e na anotação do relatório.
4. **global-teardown**: apaga os posts e os links de aprovação das sub-contas E2E e volta o modo de aprovação a "Sem aprovação", para um scheduler de dev não tentar publicá-los.

## Notas

- **Limite do refresh.** Toda abertura do app chama `POST /auth/refresh`, que, sem e-mail no corpo, conta por IP (5/min, limite `auth`). Os testes usam uma aba por login e navegam dentro do SPA; cada contexto do Playwright manda um `X-Forwarded-For` próprio (faixa de documentação 203.0.113.0/24), que a api aceita porque vem do proxy local, como o Caddy em produção.
- **Fora do CI.** O E2E não roda no `ci.yml` nem bloqueia o deploy: precisa do Compose de dev e de um navegador.
- **Dados de dev.** Só a Agência E2E é tocada. Rodar de novo recria os dados; nada do seed (`pnpm db:seed`) muda.
- **Falta cobrir** (tasks.md, tarefa 18): publicar um mês inteiro com worker e scheduler, "Publicar agora", EDITOR e VIEWER, e o composer só pelo teclado.

## Resultado de referência (14/12/2026, máquina de dev)

| Medida | Valor |
| --- | --- |
| Mês com 500 posts, p95 de 10 aberturas (CMP-NF1, meta ≤ 1,5 s) | 419 a 446 ms (mediana ≈ 0,43 s); na primeira execução, com o banco frio, 1.012 ms |
| Suíte inteira (com build da api e do web) | ≈ 45 s depois do build |
