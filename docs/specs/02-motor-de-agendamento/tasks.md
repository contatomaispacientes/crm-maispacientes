# 02 — Motor de agendamento · Tarefas

> Status: **Aprovado** · Regras: uma tarefa por vez, na ordem; cada tarefa termina com testes passando, `graphify update .` e commit. Marque `[x]` ao concluir.
> As tarefas 1 a 11 e 16 a 18 rodam sem rede externa (publisher falso e respostas gravadas). As tarefas 12 a 15 implementam cada rede contra respostas gravadas e deixam uma conferência manual em sandbox (`docs/testes/agendamento-sandbox.md`), como na spec 01. O M3 fecha com as tarefas 17 (caos) e 18 (carga).

## Base

- [x] 1. Adicionar contratos de posts e regras das redes ao `shared`
  - `post-rules.ts` (tabela do design com `POST_RULES_VERSION`, contagem por `codepoints`/`utf16`/`utf8bytes`, `validateTarget` puro, medida ausente pulada), `schemas/posts.ts` (schemas e tipos do design), `POST_FAILURE_MESSAGES` e `POST_HOLD_MESSAGES` em pt-BR, `aggregatePostStatus` (função de referência da regra do gatilho); permissões `POSTS_VIEW`, `POSTS_EDIT`, `POSTS_PUBLISH`; limite `posts_write` ligado ao throttler do server.
  - Testes: schemas rejeitam chave desconhecida e aceitam a união de opções; `ScheduleInput` com `at` e com `now`; `validateTarget` em cada linha da tabela (legenda no limite e acima nas três contagens, hashtags, menções, quantidade e tipo de mídia, JPEG no Instagram, tamanho, duração, proporção, título e privacidade obrigatórios, `FORMAT_NOT_SUPPORTED` para Stories e foto no TikTok, medida nula pulada); `aggregatePostStatus` em todas as combinações da regra; `can()` nas células novas; `posts_write` estoura no valor certo.
  - _Requisitos: AGE-01.5, AGE-02.1, AGE-02.3, AGE-03.5, AGE-NF7_

- [x] 2. Criar as tabelas do motor com RLS e o gatilho de agregação
  - `schema.prisma` e migration `<timestamp>_motor` com os cinco enums, `posts`, `post_media`, `post_targets` (colunas e índices parciais de `data-model.md`), único (`id`, `location_id`) em `assets` e `posts`, FKs compostas, `ENABLE` + `FORCE` e políticas de tenant, gatilho `post_targets_refresh_post`, grants de `crm_app` e leitura por coluna para `crm_system`.
  - Testes: `rls-coverage` com as três tabelas; contexto A não lê nem insere em B; FK composta recusa destino com conta ou mídia de outra sub-conta mesmo sem RLS; gatilho produz o mesmo status e `scheduled_at` que `aggregatePostStatus` em todas as combinações (inserir, mudar status, mudar horário, apagar destino); `crm_system` lê as colunas permitidas e não lê `caption`, `options` nem `publish_state_enc`.
  - _Requisitos: AGE-01.2, AGE-01.3, AGE-01.5, AGE-NF7_

- [x] 3. Medir a mídia no servidor e proteger mídia em uso
  - `StorageAdapter.readRange`, `openRead` e `presignGet` (com `STORAGE_PUBLIC_ENDPOINT`, validade ≤ 1 h) no adapter S3; `modules/media/asset-probe.ts` (JPEG `SOFn`, PNG `IHDR`, WebP `VP8`/`VP8L`/`VP8X`, MP4/MOV `moov` → `mvhd` e `tkhd` com rotação, por leituras parciais); fila `media` com o job `asset-probe` enfileirado pelo `complete`; `DELETE` de asset recusa com 409 `ASSET_IN_USE` quando um post não apagado o usa com destino não encerrado (ADR-021).
  - Testes: medidas certas em arquivos de amostra (`test/fixtures/media/`: JPEG progressivo, PNG, as três variantes de WebP, MP4 com `moov` no início e no fim, MOV, vídeo girado 90°); arquivo truncado ou desconhecido deixa nulo sem erro; nunca lê o arquivo inteiro (contagem de bytes lidos); `presignGet` vence em ≤ 1 h e usa o endpoint público; `ASSET_IN_USE` com rascunho e liberado com post publicado ou apagado; job leva só ids.
  - _Requisitos: AGE-02.1, AGE-07.6, AGE-NF6_

## Serviço e API

- [x] 4. Implementar criar, editar, consultar, cancelar e apagar posts
  - `modules/posts`: `POST /posts` (rascunho), `PATCH /posts/:postId` (Regra 1: versão, papel, bloqueio, destinos incluídos e tirados), `GET /posts` (datas no fuso da sub-conta, filtros por whitelist, paginação), `GET /posts/:postId`, `POST /posts/:postId/cancel`, `DELETE /posts/:postId` (Regra 4, apagar lógico); auditoria `post.created`, `post.updated`, `post.canceled`, `post.deleted`. Todas as rotas na suíte de isolamento.
  - Testes: rascunho salvo sem validação da rede; `DUPLICATE_TARGET`; conta e mídia de outra sub-conta → 404; mídia `PENDING` → `ASSET_NOT_READY`; `options` de outra plataforma → `VALIDATION_ERROR`; `POST_VERSION_CONFLICT`; EDITOR edita rascunho e recebe 403 em post agendado (estado montado direto no banco); `POST_LOCKED` com `details.targets` para destino `QUEUED`; cancelar marca só os destinos permitidos; `POST_NOT_DELETABLE`; apagado some da lista e do detalhe (404 `POST_NOT_FOUND`); lista por intervalo no fuso, por status, conta e rede, e recusa > 93 dias; VIEWER lê; auditoria sem legenda; casos de isolamento (A lê, edita, cancela e apaga post de B → 404).
  - _Requisitos: AGE-01.1, AGE-01.2, AGE-01.3, AGE-01.4, AGE-01.5, AGE-04.1, AGE-04.2, AGE-04.4, AGE-04.5, AGE-11.1, AGE-11.2, AGE-11.3, AGE-12.1, AGE-NF7_

- [x] 5. Implementar agendar e publicar agora
  - `POST /posts/:postId/schedule` e `schedule` no `POST /posts` (Regras 2 e 3): horário truncado ao minuto com folga de 60 s, contas `ACTIVE`, validação de todos os destinos com o limite diário do Instagram contado no banco, nada muda se um destino falhar; edição de destino agendado revalida (Regra 1.7); auditoria `post.scheduled` / `post.rescheduled`. `Dispatcher.kick` entra como interface vazia, ligada na tarefa 7.
  - Testes: destinos `SCHEDULED` com `run_at` em UTC a partir de horário com fuso; `SCHEDULE_IN_PAST` e `SCHEDULE_TOO_FAR` nos limites; `ACCOUNT_NOT_ACTIVE` com `details.accounts`; `POST_VALIDATION_FAILED` com problemas por destino e nenhum destino agendado; `DAILY_LIMIT` com 100 destinos do Instagram em 24 h; reagendar destino retido; `now: true`; EDITOR e VIEWER recebem 403; edição de agendado que deixa de caber → 422 e nada gravado.
  - _Requisitos: AGE-02.1, AGE-02.2, AGE-03.1, AGE-03.2, AGE-03.3, AGE-03.4, AGE-03.5, AGE-04.1, AGE-12.1, AGE-NF5_

- [x] 6. Criar o contrato dos publishers, o publisher falso e o processamento da publicação
  - `integrations/social/publishers/social-publisher.ts` (`prepare`, `publish`, `verify`, `discardPrepared`; `ProviderRejectedError`, `PublishUncertainError`), `fake.publisher.ts` (só teste: latência, recusa, erro de acesso, temporário, "queda" depois do ponto sem volta, registro de cada post "na rede"), registro por plataforma; filas `publish-<rede>` no worker; job `publish` (Regra 7: reserva `QUEUED → PUBLISHING`, `getCredentials`, `send_started_at`, `publish_state_enc` cifrado, renovação de `lease_until`, resultado) e novas tentativas da Regra 8 (`RETRYING`, `next_attempt_at`, `PLATFORM_UNAVAILABLE` depois da 5ª); auditoria de sistema `published`, `failed`, `retrying`; log `publish_lag_ms`.
  - Testes: job com `attempt` antigo ou repetido não faz nada; dois workers no mesmo job → uma publicação; sucesso grava id, link e instantes; recusa de conteúdo e de mídia → `FAILED` com mensagem pt-BR sem texto da rede; erro de acesso → conta `NEEDS_REAUTH` e destino `ON_HOLD`; conta não `ACTIVE` → `ON_HOLD` sem chamar a rede; temporário antes do envio → `RETRYING` com 1, 2, 5, 10, 30 min (relógio falso) e `PLATFORM_UNAVAILABLE` depois; temporário depois do envio → não repete sozinho; payload do job só com ids; `publish_state_enc` cifrado no banco.
  - _Requisitos: AGE-05.4, AGE-07.5, AGE-08.1, AGE-08.2, AGE-08.3, AGE-08.4, AGE-10.1, AGE-12.2, AGE-NF6, AGE-NF8_

- [x] 7. Implementar o dispatcher e a verificação antes de repetir
  - `modules/scheduling/dispatcher.ts` (Regra 5) no scheduler a cada 5 s, só na instância dona da trava: leitura com o cliente de sistema, reserva condicional por sub-conta no cliente do app, enfileiramento com `jobId` e `delay`, retenção de segurança, vencidos há mais de 30 min → `ON_HOLD`/`OVERDUE`, recuperação de `QUEUED` sem job e de `PUBLISHING` com prazo vencido; `Dispatcher.kick` ligado à api; job `verify` (Regra 7b) com `NOT_PUBLISHED`, `IN_PROGRESS`, `PUBLISHED` e `UNKNOWN`; espera do ciclo no desligamento.
  - Testes: destino vencendo em 60 s é reservado uma vez e enfileirado com o atraso certo; edição concorrente com a reserva não despacha horário antigo; destino de conta não `ACTIVE` vira `ON_HOLD`; parada simulada (relógio falso): vencido há 20 min é publicado e há 40 min fica `OVERDUE`; Redis esvaziado com destinos `QUEUED` → reenfileirados com o mesmo `jobId` e publicados uma vez; `PUBLISHING` com prazo vencido → `verify`; `verify` sem `send_started_at` repete; `UNKNOWN` → `PUBLISH_UNCONFIRMED` com a mensagem; `IN_PROGRESS` reconsulta até 30 min; publicar agora sai sem esperar o ciclo; scheduler sem a trava não despacha.
  - _Requisitos: AGE-05.1, AGE-05.2, AGE-05.3, AGE-09.1, AGE-10.1, AGE-10.2, AGE-10.3, AGE-12.2, AGE-NF1_

- [x] 8. Implementar a preparação antecipada e o descarte
  - Job `prepare` (Regra 6) enfileirado pelo dispatcher aos 10 min e pelo `kick` para horários próximos; revalidação com as opções vivas da conta (`FAILED`/`VALIDATION_FAILED` quando não passa); gravação de `prepared_version` só se o destino segue na mesma versão; job `discard-prepared` na edição, no cancelamento e no apagamento (Regras 1.8 e 4); a publicação usa o que foi preparado ou faz o caminho completo.
  - Testes: preparação acontece entre 10 min e o horário, uma vez por versão; editar depois de preparar descarta e prepara de novo; cancelar descarta; preparação que falha por motivo temporário deixa a publicação seguir pelo caminho completo no horário; regra que mudou desde o agendamento → `FAILED` sem chamar a rede; agendado para daqui a 3 min prepara e publica em seguida; conta sem acesso na preparação → `ON_HOLD`.
  - _Requisitos: AGE-02.4, AGE-04.3, AGE-06.1, AGE-06.2, AGE-06.3_

- [x] 9. Implementar a retenção, a nova tentativa manual e a decisão sobre vencidos
  - Interface `AccountStatusListener` na spec 01, chamada na transação de `markNeedsReauth`, `disconnect` e da confirmação/reconexão; `holds.service.ts` (Regra 9: reter, liberar futuros, `OVERDUE` nos vencidos); `POST .../targets/:targetId/retry` e `POST .../targets/:targetId/resolve` (três ações); `posts-counter.ts` no lugar do `NoScheduledPostsCounter`; auditoria `held`, `released`, `retried`, `overdue_resolved`. Rotas novas na suíte de isolamento.
  - Testes: `NEEDS_REAUTH` e desconexão retêm `SCHEDULED`, `QUEUED` e `RETRYING` da conta e não tocam os de outras contas; `PUBLISHING` termina pelo caminho normal; reconectar libera os futuros e deixa os vencidos `OVERDUE`; `resolve` publica agora, reagenda (com as regras de agendamento) e cancela; `resolve` fora de `OVERDUE` e `retry` fora de `FAILED` → `POST_NOT_RETRYABLE`; `retry` com conta sem acesso → `ACCOUNT_NOT_ACTIVE`; `retry` zera as tentativas automáticas e usa `attempt` novo; contagem do preview conta posts distintos agendados ou retidos; isolamento (A tenta de novo e resolve destino de B → 404).
  - _Requisitos: AGE-08.4, AGE-08.5, AGE-09.1, AGE-09.2, AGE-09.3, AGE-09.4, AGE-09.5, AGE-12.1, AGE-12.2, AGE-NF7_

- [x] 10. Enviar o e-mail de falha
  - Regra 10: trava `post-failed-mail:<postId>` por 1 h, job `mail/post-failed` com 60 s de atraso, destinatários (autor ativo + MANAGERs via `RecipientsService`), conteúdo com rede, conta, motivo pt-BR e link; Redis fora envia sem trava.
  - Testes: dois destinos falhando no mesmo minuto → um e-mail com os dois; nova falha 10 min depois → sem e-mail; depois de 1 h → novo e-mail; autor inativo não recebe; VIEWER e EDITOR que não são autores não recebem; e-mail sem legenda nem dado de acesso; Redis parado ainda envia.
  - _Requisitos: AGE-08.6, AGE-NF6_

- [x] 11. Aplicar os limites de saída
  - Regra 12: `PUBLISH_CONCURRENCY_<REDE>` validadas no `env.ts` com padrões; limitador do BullMQ por fila; contador por conta no Redis (`publish-rate:<accountId>`, TikTok 6 e demais 30 por minuto) que devolve o job com atraso (`DelayedError`) sem gastar tentativa nem mudar `attempt`.
  - Testes: concorrência respeitada por fila (publisher falso com latência); 10 destinos da mesma conta TikTok no mesmo minuto → 6 saem e 4 atrasam sem virar `RETRYING`; contas diferentes não se bloqueiam; variável inválida falha no boot.
  - _Requisitos: AGE-NF5_

## Integração com as redes

- [x] 12. Implementar o publisher do Instagram — conferência manual pendente até o app da Meta existir (`docs/testes/publicacao-sandbox.md`)
  - `instagram.publisher.ts` para os dois caminhos de login: containers de foto, carrossel (filhos + pai) e reel com links assinados; espera de `FINISHED`; `media_publish`; id e link; `content_publishing_limit` na preparação; `verify` pelo estado do container e pela lista de mídias; mapa de erro → recusa de conteúdo, de mídia, acesso ou temporário. Reconferir a tabela de regras na documentação vigente (atualizar `post-rules.ts` e o Changelog do design se mudou).
  - Testes de contrato com respostas em `test/fixtures/social/instagram/publish-*`: cada formato no caminho feliz; container em `ERROR` → `MEDIA_REJECTED`; cota esgotada → temporário; erro de acesso com subcódigos; `verify` em `PUBLISHED`, `FINISHED` e sem container. Manual: publicar foto, carrossel e reel nas contas de teste pelos dois caminhos e conferir link e id.
  - _Requisitos: AGE-07.1, AGE-07.5, AGE-07.6, AGE-08.3, AGE-10.2, AGE-NF5, AGE-NF8_

- [x] 13. Implementar o publisher do Facebook — conferência manual pendente até o app da Meta existir (`docs/testes/publicacao-sandbox.md`)
  - `facebook.publisher.ts`: texto e link em `/feed`, foto única em `/photos`, várias fotos (não publicadas + `attached_media`), vídeo em `/videos` com `file_url`; `verify` por `published_posts` com a mensagem exata (não achou → `UNKNOWN`); mapa de erro. Reconferir as regras.
  - Testes de contrato com respostas em `test/fixtures/social/facebook/publish-*`: cada formato; foto recusada; erro de acesso; 5xx; `verify` achando e não achando. Manual: publicar os quatro formatos na Página de teste.
  - _Requisitos: AGE-07.2, AGE-07.5, AGE-07.6, AGE-08.3, AGE-10.2, AGE-10.3, AGE-NF8_

- [x] 14. Implementar o publisher do TikTok — conferência manual pendente até o app do TikTok existir (`docs/testes/publicacao-sandbox.md`)
  - `tiktok.publisher.ts`: `creator_info` na preparação (privacidades e duração máxima entram na revalidação), `init` com `FILE_UPLOAD`, envio em partes lidas do storage, `publish_id` gravado antes do upload, consulta de status até `PUBLISH_COMPLETE`; `verify` pela tabela do design; mapa de erro. Reconferir as regras e o limite por minuto.
  - Testes de contrato com respostas em `test/fixtures/social/tiktok/publish-*`: caminho feliz com várias partes; privacidade fora das opções da conta → `VALIDATION_FAILED` na preparação; falha de processamento → recusa de mídia; `verify` em cada estado e sem `publish_id`. Manual: publicar um vídeo `SELF_ONLY` na conta de teste com o app sem auditoria.
  - _Requisitos: AGE-07.3, AGE-07.5, AGE-08.3, AGE-10.2, AGE-NF8_

- [x] 15. Implementar o publisher do YouTube — conferência manual pendente até o projeto do Google existir (`docs/testes/publicacao-sandbox.md`)
  - `youtube.publisher.ts`: upload resumível em partes lidas do storage com título, descrição, privacidade final e `madeForKids`, no horário (sem preparação antecipada: `videos.update`/`videos.delete` exigiriam o escopo `youtube.force-ssl`, decisão de 11/12/2026); nova tentativa retoma a sessão; `verify` pela sessão de upload (completa, incompleta → retoma, vencida → `UNKNOWN`); `quotaExceeded` temporário; mapa de erro. Registrar o pedido de aumento de cota em `docs/integrations/revisoes-plataformas.md`.
  - Testes de contrato com respostas em `test/fixtures/social/youtube/publish-*`: upload em partes; retomada da sessão; sessão em cada estado; cota esgotada; erro de acesso. Manual: publicar um vídeo no canal de teste (fica privado enquanto o projeto não tem auditoria) e conferir a retomada.
  - _Requisitos: AGE-07.4, AGE-07.5, AGE-04.3, AGE-08.3, AGE-10.2, AGE-10.3, AGE-NF5, AGE-NF8_

## Front

- [x] 16. Expor posts no `api-client` do web e mostrar a contagem real na desconexão
  - Funções e chaves de cache de posts (`['posts', locationId, filtros]`, `['post', locationId, postId]`) para a spec 03; mensagens de erro e de motivo (`POST_FAILURE_MESSAGES`, `POST_HOLD_MESSAGES`) disponíveis no front; o diálogo de desconexão continua com o texto atual, agora com a contagem real.
  - Testes: contrato das funções com `mockApi` (rotas, query serializada, erros com `details`); diálogo de desconexão mostra "N posts agendados ficarão retidos" com N vindo da API e some o aviso com 0.
  - _Requisitos: AGE-09.5, AGE-11.1, AGE-11.2_

## Qualidade e fechamento do M3

- [x] 17. Rodar o teste de caos e a varredura de segredos
  - Harness em `apps/server/test/chaos/`: api, 2 workers e scheduler como processos filhos, Postgres e Redis em contêiner, publisher falso compartilhado que registra cada post "na rede" (no Postgres de teste, fora do RLS da aplicação). Cenário: 1.000 destinos no mesmo minuto; `SIGKILL` de um worker no meio do envio, do scheduler durante o despacho e reinício do Redis com jobs na fila. Ao final, varredura dos logs de todos os processos, de `audit_logs` e dos payloads de job atrás de tokens, links assinados e legendas. Script `pnpm test:chaos` (fora do `pnpm test` padrão, documentado no README do server).
  - Testes: cada destino publicado exatamente uma vez ou `PUBLISH_UNCONFIRMED`; nenhum destino perdido (todos encerrados); varredura sem achados.
  - _Requisitos: AGE-05.1, AGE-10.1, AGE-10.2, AGE-10.3, AGE-12.2, AGE-NF3, AGE-NF6_

- [x] 18. Rodar o teste de carga do motor
  - Script `pnpm test:load:publish` (mesmo harness da 17, sem quedas): 500 destinos no mesmo minuto com 200 ms de latência no publisher falso; depois 1.000 destinos por hora por 3 horas em tempo comprimido (cada hora em `LOAD_HOUR_MS`, padrão 6 min). Teto por fila de Instagram e Facebook em 600 jobs por minuto, configurável (`PUBLISH_QUEUE_RATE_<REDE>`). Relatório com p50, p95 e p99 de `publish_lag_ms` e a taxa de sucesso, gravado em `docs/testes/agendamento-carga.md`.
  - Testes: p99 ≤ 60 s; sucesso ≥ 99,5% com o publisher falso sem recusas; fila sem acúmulo ao fim de cada hora; atraso medido a partir de `run_at`, `started_at` e `published_at` gravados no destino.
  - _Requisitos: AGE-05.2, AGE-05.4, AGE-NF1, AGE-NF2, AGE-NF4_
