# 03 — Composer e calendário · Tarefas

> Status: **Aprovado** · Regras: uma tarefa por vez, na ordem; cada tarefa termina com testes passando, `graphify update .` e commit. Marque `[x]` ao concluir.
> As tarefas 1 a 18 rodam sem rede externa (publisher falso e respostas gravadas). A tarefa 19 é a conferência manual do primeiro comentário em sandbox, pendente até o app da Meta existir (como a tarefa 18 da spec 01). O M4 fecha com a tarefa 18 (E2E).

## Base

- [x] 1. Adicionar ao `shared` os contratos do calendário, das ações em massa e do comentário
  - `date.ts`: `zonedParts`, `fromZonedParts` (horário inexistente → primeiro minuto válido depois; repetido → o primeiro), `shiftInstant` (`DAYS` no calendário local, `HOURS`/`MINUTES` em tempo absoluto), `localDate`, `weekStart` (domingo), `monthGrid` (6 semanas). `normalizeSearch`. `schemas/posts.ts`: `CalendarQuery` (≤ 42 dias), `CalendarItem`, `CalendarResponse`, `ConflictsQuery`, `PostConflict`, `BulkBody`, `BulkResult`, `BulkFailureCode`, `POST_CONFLICT_WINDOW_MIN`, `BULK_MAX_POSTS`, `FirstComment`, `PostCommentStatus`; `ListPostsQuery` com `accountIds` (no lugar de `accountId`, e o filtro do servidor acompanha); issues `COMMENT_TOO_LONG` e `COMMENT_PERMISSION_MISSING`. Os campos novos dos corpos e das respostas e o `q` da lista ficam para a tarefa 4, junto com o service: as colunas só existem depois da tarefa 2, e o schema `strict` aceitaria e descartaria esses campos em silêncio. `post-rules.ts`: `COMMENT_RULES` (tabela do design), `validateComment`, `suggestFormat`, nova `POST_RULES_VERSION`. `social.ts`: `COMMENT_SCOPES`. `POST_COMMENT_MESSAGES` e mensagens pt-BR dos `BulkFailureCode`. Limite `posts_bulk` ligado ao throttler. O `posts-api.ts` do web acompanha a troca de `accountId` por `accountIds`.
  - Testes: datas em `America/New_York` (entrada e saída do horário de verão, horário inexistente e repetido) e em `America/Sao_Paulo`; `shiftInstant` em dias mantém a hora local, em horas não; virada de mês e de ano; semana começa no domingo; `monthGrid` com 42 dias; `normalizeSearch` tira acentos e maiúsculas; `validateComment` no limite e acima (Instagram 2.200 e Facebook 8.000), hashtags e menções no Instagram, TikTok e YouTube ignorados; `suggestFormat` para cada combinação de rede e mídia; schemas strict, 43 dias recusado, `q` com 2 caracteres recusado, `amount = 0` recusado, `accountIds` > 25 recusado; `posts_bulk` estoura no valor certo.
  - _Requisitos: CMP-01.3, CMP-01.6, CMP-02.5, CMP-03.2, CMP-09.1, CMP-10.2, CMP-10.5, CMP-11.2, CMP-NF4_

- [x] 2. Criar o schema do composer com RLS
  - `schema.prisma` e migration `<timestamp>_composer`: extensão `pg_trgm`; `posts.first_comment`, `planned_at`, `search_text` com os CHECKs e índices de `data-model.md` (GIN `gin_trgm_ops`, parcial de `planned_at`); `post_targets.first_comment_override` e único (`id`, `location_id`); enum `post_comment_status`; tabela `post_comments` com FK composta, CHECKs (`platform`, `auto_retries`), índices parciais, `ENABLE` + `FORCE` e política de tenant; DML para `crm_app`; leitura por coluna para `crm_system`. Preenche `search_text` dos posts existentes na migration.
  - Testes: `rls-coverage` com `post_comments`; contexto A não lê nem insere comentário de B; FK composta recusa comentário de destino de outra sub-conta mesmo sem RLS; CHECKs recusam comentário de 8.001 caracteres e plataforma TikTok; `crm_system` lê as colunas permitidas de `post_comments` e não lê `posts.first_comment` nem `search_text`; índice de `search_text` usado na busca (`EXPLAIN`).
  - _Requisitos: CMP-03.2, CMP-11.3, CMP-NF4, CMP-NF6_

## Integração externa

- [x] 3. Adicionar o primeiro comentário aos publishers do Instagram e do Facebook
  - `SocialPublisher` ganha `publishComment` e `verifyComment` (opcionais por rede); Instagram `POST /{ig-media-id}/comments` e busca em `/{media}/comments`; Facebook `POST /{post-id}/comments` com o token da Página, `permalink_url` e busca em `/{post}/comments?filter=stream`; mapa de erro do comentário (temporário, recusa, permissão `#10`/`#200`, token `#190`); publisher falso com comentários (latência, recusa, falta de permissão, queda depois do envio, registro "na rede"). Respostas gravadas em `test/fixtures/social/<rede>/comment-*`, sem tokens nem ids reais.
  - Testes de contrato: envio feliz nas duas redes (Instagram sem link, Facebook com link); recusa → erro de recusa com chave de mensagem; permissão faltando e token inválido mapeados; `verifyComment` acha pelo texto exato, pela conta própria e pelo horário, ignora comentário igual de outra pessoa ou anterior ao envio, e devolve `NOT_PUBLISHED` sem achar; nenhuma rede real.
  - _Requisitos: CMP-11.3, CMP-11.4, CMP-11.6_

## Serviço e API

- [x] 4. Estender criar, editar, listar e detalhar posts com o dia pretendido, a busca e o comentário
  - `shared`: `plannedAt`, `firstComment` e `firstCommentOverride` nos corpos; `q` no `ListPostsQuery`; campos novos de `PostSummary`, `PostDetail` e `PostTargetView` (vindos da tarefa 1).
  - `posts.service`: `plannedAt` (sem validação de horário; ao agendar, `planned_at = at`), `firstComment` e `firstCommentOverride` com o bloqueio da Regra 1.6 da spec 02 estendido, `search_text` recalculado na mesma transação, validação do comentário e da permissão (`COMMENT_SCOPES` ⊆ escopos do grant → senão issue `COMMENT_PERMISSION_MISSING` no 422); `GET /posts` com `q` (escapando `%`, `_` e `\`) e `accountIds`; `PostSummary`/`PostDetail` com `plannedAt`, `thumbnail`, `mediaCount`, `firstComment` e `comment` por destino. Spec 01: `HealthService` grava os escopos lidos em `social_grants.scopes`; `SocialAccountDto.canComment`.
  - Testes: rascunho com `plannedAt` no passado aceito; agendar grava `planned_at`; comentário acima do limite → `COMMENT_TOO_LONG` só ao agendar (rascunho aceita); conta sem `instagram_manage_comments` ou `pages_manage_engagement` → `COMMENT_PERMISSION_MISSING` naquele destino e nada agendado; comentário ignorado em TikTok e YouTube; mudar comentário de destino publicado → `POST_LOCKED`; busca sem acento e sem maiúsculas, com `%` e `_` literais; filtro por várias contas; `thumbnail` e `mediaCount`; verificação diária grava escopos e `canComment` muda; casos de isolamento (busca e filtros não trazem posts de B).
  - _Requisitos: CMP-01.5, CMP-03.1, CMP-03.2, CMP-04.3, CMP-08.1, CMP-08.2, CMP-11.1, CMP-11.2, CMP-11.5, CMP-NF4_

- [x] 5. Implementar a consulta do calendário, os conflitos e os ids da seleção
  - `calendar.service.ts` e rotas `GET /posts/calendar` (Regra 2: intervalo no fuso, rascunhos por `planned_at`, filtros, teto de 2.000 com `truncated`, `days` com os mesmos filtros por `Prisma.sql` parametrizado, conflitos sem filtros, `reschedulable`), `GET /posts/conflicts` e `GET /posts/ids` (até 501 ids e `total`). Todas na suíte de isolamento.
  - Testes: intervalo começa e termina na meia-noite da sub-conta; rascunho aparece pelo `planned_at` e some quando apagado; filtros de status, contas, rede e busca; `days` conta com os filtros e sem o teto; conflito a 59 min marca os dois e a 60 min não; post fora do filtro ainda conflita; cancelado, rascunho e falho não conflitam; 2.001 posts → `truncated`; 43 dias → `VALIDATION_ERROR`; `reschedulable` falso com destino `QUEUED`; `conflicts` exclui o próprio post; `ids` com 600 posts devolve 501 ids e `total = 600`; VIEWER lê; isolamento (A não vê itens, contagens, conflitos nem ids de B); consulta de um mês com 2.000 destinos em ≤ 300 ms (p95 de 20 execuções, registrado no relatório do teste).
  - _Requisitos: CMP-01.1, CMP-01.2, CMP-01.3, CMP-02.1, CMP-02.2, CMP-02.4, CMP-02.5, CMP-03.1, CMP-03.2, CMP-10.1, CMP-NF1, CMP-NF4_

- [ ] 6. Implementar as ações em massa
  - `bulk.service.ts` e `POST /posts/bulk` (Regra 3): ids sem repetição, teto de 500 com `BULK_TOO_LARGE`, uma transação por post chamando o service da ação individual, `SHIFT` com `shiftInstant` no fuso da sub-conta e `POST_NOT_SCHEDULED`, `CANCEL` e `DELETE` pela Regra 4 da spec 02, `BulkResult` com mensagens pt-BR, auditoria por post com `bulkId` e linha `post.bulk_action`; limite `posts_bulk`. Na suíte de isolamento.
  - Testes: adiar 2 dias mantém a hora local atravessando o horário de verão (sub-conta em `America/New_York`); adiar 3 horas e −30 minutos; post travado, no passado depois do deslocamento, com conta não `ACTIVE` e rascunho sem horário entram em `failed` com o código e os demais mudam; cancelar e apagar em massa com post não apagável no meio; 501 ids → `BULK_TOO_LARGE` e nada muda; id repetido conta uma vez; EDITOR e VIEWER → `FORBIDDEN`; auditoria de cada post e da ação com as contagens; id de B → `POST_NOT_FOUND` na linha e B intacto; 500 posts em ≤ 15 s.
  - _Requisitos: CMP-10.2, CMP-10.3, CMP-10.4, CMP-10.5, CMP-10.6, CMP-10.7, CMP-NF4_

- [ ] 7. Publicar o primeiro comentário depois do post
  - `comment.service.ts` (Regra 4): criação do `post_comments` na transação do `PUBLISHED` (publicação e verificação da spec 02), `kick` depois do commit, jobs `comment` e `verify-comment` nas filas `publish-instagram`/`publish-facebook` com a reserva condicional e o `jobId` do design, novas tentativas 1, 2, 5, 10, 30 min, verificação com prazo de 30 min, `FAILED` com mensagens de `POST_COMMENT_MESSAGES`, `markGrantNeedsReauth` no token inválido; dispatcher com os comentários vencidos e os prazos vencidos (cliente de sistema, só ids); auditoria `post_comment.published` / `post_comment.failed` sem texto.
  - Testes: destino publicado com comentário cria `PENDING` e envia uma vez; sem comentário ou em TikTok não cria; job repetido ou com `attempt` antigo não faz nada; temporário antes do envio → `RETRYING` com a sequência (relógio falso) e `FAILED` depois da 5ª; queda depois do envio → verificação acha e marca `PUBLISHED` sem repetir, ou não acha e repete; verificação sem resposta por 30 min → `FAILED` com "confira na rede"; recusa e falta de permissão → `FAILED` sem novas tentativas; token inválido → conta `NEEDS_REAUTH`; o destino continua `PUBLISHED` em todos os casos; dispatcher recupera job perdido (Redis limpo); `PostDetail` mostra status, link e motivo; texto fora de logs, auditoria e payloads.
  - _Requisitos: CMP-11.3, CMP-11.4, CMP-11.6, CMP-11.7, CMP-NF6_

- [ ] 8. Ampliar o teste de caos com o primeiro comentário
  - `test/chaos`: metade dos 1.000 destinos (Instagram e Facebook) com comentário; a "rede" de caos registra os comentários; mesmas quedas da spec 02 (worker no meio do envio do post e do comentário, scheduler, Redis sem persistência).
  - Testes: ao final, cada post publicado exatamente uma vez ou `PUBLISH_UNCONFIRMED`, e cada comentário publicado no máximo uma vez, com os não publicados em `FAILED` com motivo; varredura de segredos sem o texto dos comentários nos logs. Resultado registrado em `docs/testes/agendamento-carga.md`.
  - _Requisitos: CMP-NF6_

## Front

- [x] 9. Criar a página do calendário com a barra, os filtros na URL e a visão Lista
  - Rota `/l/:locationId/calendario` e item "Calendário" na navegação; `posts-api.ts` com `calendar`, `ids`, `conflicts` e `bulk`; `calendar-url.ts` (zod com `.catch` por campo, última visão no `localStorage` por usuário); barra com "‹ ›", "Hoje", seletor de visão, filtros de status, contas e rede, busca com espera de 300 ms e mínimo de 3 caracteres, "Limpar filtros" e o fuso visível; `list-view.tsx` com legenda, miniatura e "+N", status, horário e contas, paginação, cartões a 375 px; estados de carregando, vazio e erro. As visões Mês, Semana e Dia entram na tarefa 10 (até lá, mostram a Lista).
  - Testes de componente: URL ⇄ estado nos dois sentidos; filtro inválido e visão desconhecida caem no padrão sem erro; última visão lembrada por usuário; "Limpar filtros" mantém visão e data; busca só vai à URL com 3 caracteres; fuso da sub-conta exibido; datas dd/mm/aaaa e hora 24 h; Lista a 375 px; `axe` sem violações.
  - _Requisitos: CMP-01.3, CMP-01.4, CMP-01.5, CMP-01.6, CMP-03.1, CMP-03.2, CMP-03.3, CMP-03.4, CMP-03.5, CMP-NF3_

- [ ] 10. Implementar as visões Mês, Semana e Dia com os cards
  - `month-view.tsx` (6 semanas a partir de domingo, contagem por dia, até 3 cards e "+N" em popover), `time-grid-view.tsx` (00h a 23h, linhas de 15 min, posição pelo horário no fuso da sub-conta, contagem no cabeçalho da Semana, linha do "agora"), `post-card.tsx` (hora, trecho, miniatura, contas com bolinha de status, faixa de texto de falha, retenção e conflito, rascunho tracejado) com prévia no hover e no foco (HoverCard); grade ARIA com tabindex móvel (setas, Enter, Esc); aviso de `truncated`; consulta a cada 60 s e ao voltar o foco.
  - Testes de componente: Mês posiciona pelo dia no fuso da sub-conta com o navegador em outro fuso; "+N" abre o dia inteiro; contagem vem de `days`; grade posiciona às 14:30 na linha certa; card mostra o status de cada destino e o texto do problema (não só cor); conflito marcado; prévia abre no hover e no foco do teclado; setas mudam de dia e de horário e Enter abre o post; aviso de `truncated`; `axe` sem violações.
  - _Requisitos: CMP-01.1, CMP-01.2, CMP-02.1, CMP-02.2, CMP-02.3, CMP-02.4, CMP-02.5, CMP-02.6, CMP-NF2_

- [ ] 11. Criar o composer: contas, legenda, ajustes por rede, mídia e validação ao vivo
  - Rotas `posts/novo` (lê `data`, `hora` e `conta` da query) e `posts/:postId`; `composer-form.ts` (formulário ⇄ `CreatePostBody`/`UpdatePostBody`, um horário por post); `account-picker.tsx` (busca, todas, limpar, status, "Reconectar", desconectada só se destino); legenda-base com contador pelo menor limite; "Personalizar por rede" com abas (legenda, comentário, formato sugerido e opções de cada rede) e confirmação ao desligar com ajustes; primeiro comentário com o aviso de redes e de `canComment`; `media-field.tsx` (biblioteca, envio com `lib/upload.ts`, reordenar com `@dnd-kit` e teclado); `issues.ts` (`validateTarget` e `validateComment` ao vivo, 422 mapeado por destino e campo); "Salvar rascunho" (com `plannedAt`); saída com alterações (`useBlocker` e `beforeunload`); diálogo de `POST_VERSION_CONFLICT` com "Copiar meu texto" e "Recarregar". Instala `@dnd-kit/core` (ADR-022).
  - Testes de componente: link `posts/:postId` abre o post; contas `NEEDS_REAUTH` com aviso e "Reconectar"; desconectada só aparece se já é destino; contador usa o menor limite e, nas abas, o da rede; formato sugerido muda com a mídia; problemas aparecem ao digitar e os do 422 no campo certo; comentário acima do limite e conta sem permissão avisados; reordenar mídia pelo teclado; rascunho salvo com dia pretendido; sair com alterações pede confirmação; conflito de versão não descarta o texto; VIEWER só leitura; `axe` sem violações.
  - _Requisitos: CMP-04.1, CMP-04.2, CMP-04.3, CMP-04.4, CMP-04.5, CMP-04.6, CMP-04.7, CMP-04.8, CMP-04.9, CMP-06.1, CMP-06.7, CMP-11.1, CMP-11.2, CMP-11.5_

- [x] 12. Criar a pré-visualização por rede
  - `previews/` para Instagram (feed com proporção pela primeira mídia entre 4:5 e 1,91:1, carrossel com navegação, Reel 9:16), Facebook (texto, link, foto, vídeo), TikTok (9:16 com legenda sobreposta) e YouTube (16:9 ou 9:16, título e descrição); avatar e nome da conta; corte com "mais" (`truncation.ts`); abas por rede; vídeo com `preload="metadata"`; prévia em aba abaixo de 1280 px.
  - Testes de componente: uma aba por rede escolhida; proporção certa por formato; carrossel navega pelo teclado; legenda cortada no limite de cada rede com "mais"; mudar legenda, mídia, formato ou opção atualiza a prévia sem recarregar; ajuste por rede aparece só na aba dela; `axe` sem violações.
  - _Requisitos: CMP-05.1, CMP-05.2, CMP-05.3_

- [ ] 13. Implementar agendar, publicar agora e o aviso de conflito no composer
  - `schedule-dialog.tsx` (grade do mês pequena, hora `HH:mm` em 24 h com sugestões de 5 em 5 minutos e digitação livre, fuso visível, dias fora de `[agora, agora + 365 dias]` desabilitados e checagem ao confirmar); "Agendar", "Reagendar" e "Salvar alterações" para MANAGER; "Publicar agora" com diálogo listando as contas; `ACCOUNT_NOT_ACTIVE` com as contas e "Reconectar"; conflito pela rota `conflicts` com aviso não bloqueante; sucesso com toast e volta ao calendário no dia do post.
  - Testes de componente: EDITOR não vê "Agendar" nem "Publicar agora"; hora aceita 09:07 e sugere 09:05/09:10; sem AM/PM; dia passado e além de 365 dias desabilitados, horário passado de hoje recusado; publicar agora pede confirmação com as contas; `ACCOUNT_NOT_ACTIVE` lista as contas; conflito avisado e agendamento segue; sucesso volta ao calendário com `data` do post; `axe` sem violações.
  - _Requisitos: CMP-02.5, CMP-06.1, CMP-06.2, CMP-06.3, CMP-06.4, CMP-06.5, CMP-06.6, CMP-06.7_

- [ ] 14. Criar o painel dos destinos com as ações e a atualização do status
  - `targets-panel.tsx`: conta, formato, status (rótulo e texto), horário, tentativas, motivo pt-BR, "Ver na rede"; destino travado em leitura com o porquê; "Tentar de novo", "Reconectar conta", decisão sobre vencidos (publicar agora, reagendar com o diálogo da tarefa 13, cancelar), "Cancelar post" e "Apagar" com confirmação; linha do comentário (status, link, motivo); consulta a cada 15 s com a aba visível e ao voltar o foco; usável a 375 px.
  - Testes de componente: cada ação aparece só no estado e no papel certos (MANAGER, EDITOR só apaga rascunho, VIEWER nenhuma); destino `QUEUED` em leitura com o motivo; `OVERDUE` com as três ações; comentário `FAILED` com o motivo e destino ainda publicado; status novo aparece sem recarregar (relógio falso, 15 s); sem consulta com a aba oculta; layout a 375 px; `axe` sem violações.
  - _Requisitos: CMP-07.1, CMP-07.2, CMP-07.3, CMP-07.4, CMP-07.5, CMP-07.6, CMP-07.7, CMP-11.4, CMP-11.6, CMP-NF3_

- [ ] 15. Criar posts a partir do calendário
  - Clique ou Enter em espaço vazio: na grade, `posts/novo` com dia e hora do horário; no Mês, com o dia e 09:00 (hoje depois das 09:00: próxima hora cheia); passado sem reação; conta do filtro quando há exatamente uma; nada para VIEWER.
  - Testes de componente: clique às 14:15 de amanhã abre com `data` e `hora=14:15`; dia do Mês abre com 09:00; hoje às 10:20 abre com 11:00; horário passado e dia passado não reagem; filtro com uma conta leva `conta`, com duas não; VIEWER sem a opção; Enter no espaço vazio faz o mesmo.
  - _Requisitos: CMP-08.1, CMP-08.2, CMP-08.3, CMP-08.4, CMP-08.5_

- [ ] 16. Implementar arrastar para reagendar e "Mover para…"
  - `calendar-dnd.tsx` com `@dnd-kit` (sensores de ponteiro e teclado, anúncios pt-BR): só MANAGER e só `reschedulable`; Mês mantém a hora local, grade em passos de 15 min; recusa local de horário passado; `schedule` com atualização otimista e rollback com a mensagem do código; toast com "Desfazer" por 8 s (some se o anterior já passou); `move-dialog.tsx` no menu do card.
  - Testes de componente: soltar em outro dia do Mês mantém 09:30 local; soltar na grade às 16:45; soltar no passado volta sem chamar a API; `POST_LOCKED` e `POST_VALIDATION_FAILED` voltam o card e mostram o motivo; "Desfazer" chama `schedule` com o horário anterior; EDITOR, VIEWER, rascunho e publicado não arrastam; arrastar pelo teclado (espaço, setas, espaço) com anúncio; "Mover para…" reagenda sem mouse.
  - _Requisitos: CMP-09.1, CMP-09.2, CMP-09.3, CMP-09.4, CMP-09.5, CMP-09.6, CMP-09.7, CMP-NF2_

- [ ] 17. Implementar a seleção e as ações em massa na Lista
  - Caixa por linha, "Selecionar página", "Selecionar todos os N" (`ids`; com `total > 500`, desabilitado com a explicação); barra com "Adiar" (quantidade, unidade e direção), "Cancelar" e "Apagar", com confirmação da quantidade; progresso indeterminado; diálogo "X de Y atualizados" com a tabela dos que falharam e o motivo; só MANAGER.
  - Testes de componente: seleção por linha, por página e por filtro com a contagem; mais de 500 desabilita com a mensagem de `BULK_TOO_LARGE`; adiar monta o corpo certo (para trás vira `amount` negativo); confirmação mostra a quantidade; resultado parcial lista código e mensagem; EDITOR e VIEWER sem caixas nem barra; `axe` sem violações.
  - _Requisitos: CMP-10.1, CMP-10.2, CMP-10.3, CMP-10.4, CMP-10.5, CMP-10.7_

## Fechamento

- [ ] 18. Criar os testes E2E do composer e do calendário (marco M4)
  - Pacote `e2e/` com `@playwright/test` (do `stack.md`): sobe api, worker e scheduler com o publisher falso e o web pelo `vite preview`, com Postgres, Redis e RustFS do `docker-compose.dev.yml`; semente com uma sub-conta, contas nas quatro redes, MANAGER, EDITOR e VIEWER; script `pnpm test:e2e`.
  - Testes: MANAGER cria posts pelo clique no vazio e agenda um mês (30 posts nas quatro redes), arrasta um, adia 5 em massa, publica agora um, e todos saem no horário com o publisher falso; EDITOR cria rascunho pelo calendário e não vê "Agendar"; VIEWER só lê; Mês com 500 posts abre em ≤ 1,5 s (p95 de 10 aberturas); navegação só por teclado no calendário e no composer.
  - _Requisitos: CMP-06.1, CMP-08.1, CMP-09.1, CMP-10.2, CMP-NF1, CMP-NF2, CMP-NF5_

- [ ] 19. Validar o primeiro comentário em sandbox
  - `docs/testes/composer-sandbox.md` com o roteiro, só com apps e contas de teste (CON-NF2); depende do app da Meta (tarefa 18 da spec 01): configurações com `instagram_manage_comments` e `pages_manage_engagement`; respostas reais conferidas contra as fixtures da tarefa 3.
  - Testes (manual): comentário no Instagram pelos dois caminhos e na Página de teste, com link onde a rede devolve; conta conectada sem a permissão de comentar → agendamento recusado com "Reconectar"; reconectar com a permissão e agendar; remover a permissão na rede, rodar a verificação diária e ver o aviso no composer.
  - _Requisitos: CMP-11.3, CMP-11.5, CMP-11.6, CMP-NF5_
