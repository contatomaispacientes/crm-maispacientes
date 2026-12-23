# Modelo de dados

> Status: **Aprovado** · 30/11/2026 · Fonte da verdade do schema. Toda mudança aqui vem junto com a migration Prisma (e a política RLS) no mesmo commit.
> Modelo completo de referência para as próximas specs: seções 5.3, 10.1.3 e 10.2.4 de `docs/reference/spec-gestao-marketing-crm.md`.

## Roles do Postgres

| Role | Usado por | Privilégios |
| --- | --- | --- |
| `crm_owner` | migrations | Dono das tabelas; DDL. Nunca usado pela aplicação em execução |
| `crm_app` | api, worker | `SELECT/INSERT/UPDATE/DELETE` nas tabelas da aplicação; **sem DDL**; `NOBYPASSRLS` |
| `crm_system` | scheduler (módulos `scheduling` e `health`) | Leitura nas tabelas que o scheduler precisa; `BYPASSRLS` |

Todas as tabelas com tenant usam `ENABLE` + `FORCE ROW LEVEL SECURITY`.

## Classes de tabela e política RLS

| Classe | Política (`USING` e `WITH CHECK`) |
| --- | --- |
| **Tenant** (tem `location_id`) | `location_id = nullif(current_setting('app.location_id', true), '')::uuid` |
| **Agência** (tem `agency_id`) | `agency_id = nullif(current_setting('app.agency_id', true), '')::uuid` |
| **Sistema** (auth interna) | Sem RLS; acessadas só pelos módulos `auth`/`users` |

Sem `app.location_id`/`app.agency_id` definidos, as políticas comparam com `NULL` e **nenhuma linha passa** (fail closed).

## Tabelas da Fase 1 (spec 00)

### agencies — classe Agência (filtra por `id`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| name | text | |
| created_at, updated_at | timestamptz | |

### locations — classe Agência
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| agency_id | uuid FK → agencies | |
| name | text | 2–120 caracteres; único por agência entre as ativas, sem diferenciar maiúsculas (índice parcial `locations_agency_active_name_key` em `(agency_id, lower(name)) WHERE status = 'ACTIVE'`) |
| timezone | text | IANA; padrão `America/Sao_Paulo` |
| status | enum `ACTIVE`, `ARCHIVED` | Arquivar esconde a sub-conta; não apaga dados |
| created_at, updated_at | timestamptz | |

Único `(id, agency_id)`: alvo da FK composta de `location_users`.

### users — classe Sistema (consultas sempre filtram por `agency_id` no service)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| agency_id | uuid FK → agencies | |
| name | text | |
| email | citext único | |
| password_hash | text nulo | argon2id; nulo até aceitar o convite |
| agency_role | enum `OWNER`, `ADMIN`, `MEMBER` | Sempre ≥ 1 OWNER ativo |
| active | boolean | |
| totp_secret | text nulo | AES-256-GCM com `TOKEN_ENCRYPTION_KEY` |
| totp_enabled_at | timestamptz nulo | Obrigatório para OWNER/ADMIN |
| totp_last_step | int nulo | Impede reuso do código |
| last_login_at, created_at, updated_at | timestamptz | |

### location_users — classe Agência (via join) · PK (`location_id`, `user_id`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| location_id | uuid | FK composta `(location_id, agency_id) → locations (id, agency_id)`, cascata |
| user_id | uuid FK → users | Só usuários `MEMBER` (OWNER/ADMIN já têm acesso total) |
| role | enum `MANAGER`, `EDITOR`, `VIEWER` | |
| agency_id | uuid | Desnormalizado para a política RLS; a FK composta garante que é a agência da sub-conta |
| created_at | timestamptz | |

### user_invites — classe Sistema
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| user_id | uuid FK → users | |
| token_hash | text único | SHA-256 do token; o token só existe no e-mail |
| expires_at | timestamptz | 72 h |
| used_at | timestamptz nulo | Uso único |
| created_by | uuid FK → users | |

### refresh_tokens — classe Sistema
Portada do SisteminhaFinanceiro sem mudança de regra (refresh opaco guardado como HMAC, rotação, detecção de reuso, inatividade).

### auth_lockouts — classe Sistema
| Coluna | Tipo | Regra |
| --- | --- | --- |
| email_hash | text PK | HMAC do e-mail digitado (exista a conta ou não) |
| failed_count | int | Falhas dentro da janela atual |
| window_started_at | timestamptz | Início da janela de 15 min (FND-02.5: 10 falhas em 15 min); o Financeiro contava falhas seguidas, sem janela |
| locked_until | timestamptz nulo | Bloqueio de 15 min |
| updated_at | timestamptz | |

### audit_logs — classe Agência
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| agency_id | uuid | |
| location_id | uuid nulo | Preenchido quando a ação é dentro de uma sub-conta |
| user_id | uuid nulo | Nulo em ações do sistema |
| action | text | ex.: `location.created`, `user.role_changed`, `auth.login_failed` |
| entity, entity_id | text | |
| data | jsonb | Antes/depois, já mascarado |
| ip_hash | text nulo | |
| created_at | timestamptz | Índices: (`agency_id`, `created_at`), (`entity`, `entity_id`) |

### assets — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| kind | enum `IMAGE`, `VIDEO`, `DOCUMENT` | Derivado do MIME |
| file_name | text | Nome original, só para exibição (sanitizado) |
| storage_key | text único | Gerada no servidor: `locations/{location_id}/assets/{id}` |
| mime | text | Da lista permitida |
| size_bytes | bigint | ≤ limite do tipo |
| width, height | int nulo | |
| duration_ms | int nulo | Vídeo |
| status | enum `PENDING`, `READY` | `READY` só após HEAD no storage |
| created_by | uuid FK → users | |
| created_at, updated_at | timestamptz | Índice: (`location_id`, `created_at desc`) |

## Tabelas da spec 01 (Conexões) — design aprovado

Enums: `social_platform` (`FACEBOOK`, `INSTAGRAM`, `TIKTOK`, `YOUTUBE`) · `social_auth_provider` (`META_FACEBOOK`, `META_INSTAGRAM`, `TIKTOK`, `GOOGLE`) · `social_account_type` (`FACEBOOK_PAGE`, `INSTAGRAM_BUSINESS`, `INSTAGRAM_CREATOR`, `TIKTOK_PROFILE`, `YOUTUBE_CHANNEL`) · `social_account_status` (`ACTIVE`, `NEEDS_REAUTH`, `DISCONNECTED`) · `social_grant_status` (`PENDING`, `ACTIVE`) · `social_reauth_reason` (`TOKEN_REVOKED`, `TOKEN_EXPIRED`, `PASSWORD_CHANGED`, `PERMISSION_REMOVED`, `ACCOUNT_UNAVAILABLE`, `AUTH_ERROR`) · `social_notice_kind` (`EXPIRY_7D`, `EXPIRY_1D`, `NEEDS_REAUTH`).

**Referências entre estas tabelas são compostas com `location_id`** (`(grant_id, location_id)`, `(invite_id, location_id)`, `(connected_via_invite_id, location_id)`, `(account_id, location_id)`), com único `(id, location_id)` no alvo: o Postgres confere FK sem aplicar o RLS, e assim o banco recusa apontar para a linha de outra sub-conta.

Colunas `*_enc` guardam texto cifrado com AES-256-GCM (`TOKEN_ENCRYPTION_KEY`, com `keyVersion`); nunca saem da api/worker.

### social_grants — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| auth_provider | `social_auth_provider` | |
| external_user_id | text | Id do usuário na rede (Meta user id, IG user id, TikTok open_id, Google sub) |
| status | `social_grant_status` | `PENDING` até a seleção; `ACTIVE` depois |
| access_token_enc | text | |
| refresh_token_enc | text nulo | TikTok e Google |
| access_expires_at | timestamptz nulo | Interno (janela de renovação) |
| refresh_expires_at | timestamptz nulo | Interno |
| reauth_at | timestamptz nulo | Quando a pessoa terá de entrar de novo; `null` = renovação automática (validade exibida) |
| scopes | text[] | Concedidos |
| pending_candidates_enc | text nulo | Candidatos (JSON cifrado, com tokens de Página); só em `PENDING` |
| pending_expires_at | timestamptz nulo | `created_at` + 30 min; só em `PENDING` |
| created_by_user_id | uuid FK → users nulo | Quem iniciou (fluxo interno) |
| invite_id | uuid FK → social_connect_invites nulo | Convite de origem; exatamente um entre `created_by_user_id` e `invite_id` (CHECK) |
| created_at, updated_at | timestamptz | Índices: (`location_id`, `auth_provider`, `external_user_id`) único entre `ACTIVE` (parcial); (`status`, `pending_expires_at`); (`access_expires_at`); (`reauth_at`) |

### social_accounts — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| grant_id | uuid FK → social_grants nulo | `null` quando `DISCONNECTED`; FK composta com `location_id`, `ON DELETE SET NULL (grant_id)` |
| platform | `social_platform` | |
| auth_provider | `social_auth_provider` | Caminho da última conexão |
| type | `social_account_type` | |
| external_id | text | Id da conta na rede (IG: id da conta profissional, igual nos dois caminhos) |
| name | text | |
| username | text nulo | |
| avatar_key | text nulo | `locations/{location_id}/social-accounts/{id}/avatar` |
| access_token_enc | text nulo | Token próprio do ativo (Página do Facebook; IG vinculado usa o da Página) |
| status | `social_account_status` | |
| status_reason | `social_reauth_reason` nulo | Preenchido em `NEEDS_REAUTH` |
| status_changed_at | timestamptz | |
| notice_cycle | int | Padrão 0; +1 ao voltar a `ACTIVE` (rearma os avisos) |
| connected_at | timestamptz | Última conexão |
| connected_by_user_id | uuid FK → users nulo | |
| connected_via_invite_id | uuid FK → social_connect_invites nulo | |
| disconnected_at | timestamptz nulo | |
| last_checked_at | timestamptz nulo | Última verificação de saúde |
| created_at, updated_at | timestamptz | Único (`location_id`, `platform`, `external_id`); índices (`location_id`, `status`), (`grant_id`) |

### social_account_claims — classe Agência
Uma linha por conta externa conectada (não `DISCONNECTED`) na agência. Garante CON-03.1 entre sub-contas sem cliente de sistema.
| Coluna | Tipo | Regra |
| --- | --- | --- |
| agency_id | uuid | |
| platform | `social_platform` | |
| external_id | text | PK (`agency_id`, `platform`, `external_id`) |
| location_id | uuid | FK composta (`location_id`, `agency_id`) → locations (`id`, `agency_id`) |
| account_id | uuid FK → social_accounts | Único; FK composta com `location_id`, `ON DELETE CASCADE` |
| created_at | timestamptz | |

### social_connect_invites — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| token_hash | text único | SHA-256 da parte secreta do token; o token só aparece na criação |
| platforms | `social_platform`[] | ≥ 1 |
| expires_at | timestamptz | `created_at` + 1 a 30 dias |
| revoked_at | timestamptz nulo | |
| revoked_by | uuid FK → users nulo | |
| created_by | uuid FK → users | |
| created_at | timestamptz | Índice (`location_id`, `created_at desc`) |

### social_account_notices — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| account_id | uuid FK → social_accounts | `ON DELETE CASCADE` |
| location_id | uuid | Para a política RLS |
| kind | `social_notice_kind` | |
| cycle | int | `social_accounts.notice_cycle` no envio |
| sent_at | timestamptz | PK (`account_id`, `kind`, `cycle`): um aviso por conta, marco e ciclo |

Roles: `crm_app` com DML nas cinco; `crm_system` lê só colunas: `social_grants` (`id`, `location_id`, `auth_provider`, `status`, `access_expires_at`, `refresh_expires_at`, `reauth_at`, `pending_expires_at`) e `social_accounts` (`id`, `location_id`, `status`, `grant_id`), para as varreduras do scheduler. Nas outras três não lê nada.

## Tabelas da spec 02 (Motor de agendamento) — design aprovado

Enums: `post_status` (`DRAFT`, `SCHEDULED`, `PUBLISHING`, `PUBLISHED`, `PARTIALLY_FAILED`, `FAILED`, `ON_HOLD`, `CANCELED`) · `post_target_status` (`DRAFT`, `SCHEDULED`, `QUEUED`, `PUBLISHING`, `RETRYING`, `PUBLISHED`, `FAILED`, `ON_HOLD`, `CANCELED`) · `post_format` (`PHOTO`, `CAROUSEL`, `REEL`, `TEXT`, `LINK`, `VIDEO`) · `post_failure_reason` (`VALIDATION_FAILED`, `CONTENT_REJECTED`, `MEDIA_REJECTED`, `PLATFORM_UNAVAILABLE`, `PUBLISH_UNCONFIRMED`) · `post_hold_reason` (`ACCOUNT_NEEDS_REAUTH`, `ACCOUNT_DISCONNECTED`, `OVERDUE`).

Referências entre as tabelas compostas com `location_id` (ADR-018), com único `(id, location_id)` em `posts`.

### posts — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| caption | text | Legenda-base; ≤ 65.000 (o limite de cada rede é da validação) |
| version | int | Começa em 1; +1 a cada edição (concorrência otimista e versão da preparação) |
| status | `post_status` | **Derivado** dos destinos pelo gatilho `post_targets_refresh_post` |
| scheduled_at | timestamptz nulo | **Derivado**: menor `run_at` dos destinos não cancelados |
| created_by | uuid FK → users | |
| updated_by | uuid FK → users nulo | |
| deleted_at | timestamptz nulo | Apagar é lógico; some das listas |
| created_at, updated_at | timestamptz | Índices: (`location_id`, `scheduled_at`) parcial `deleted_at IS NULL`; (`location_id`, `status`) |

### post_media — classe Tenant · PK (`post_id`, `position`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| post_id | uuid | FK composta (`post_id`, `location_id`) → posts, cascata |
| location_id | uuid | |
| asset_id | uuid | FK composta (`asset_id`, `location_id`) → assets (`id`, `location_id`), `ON DELETE CASCADE` (o service recusa apagar asset em uso: `ASSET_IN_USE`) |
| position | int | 0 a 9 (CHECK) · Índice (`asset_id`) para a FK em cascata e a recusa `ASSET_IN_USE` |

`assets` ganha único (`id`, `location_id`) como alvo da FK; `width`, `height` e `duration_ms` passam a ser preenchidos pela medição (ADR-021).

### post_targets — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| post_id | uuid | FK composta (`post_id`, `location_id`) → posts, cascata |
| location_id | uuid FK → locations | |
| account_id | uuid | FK composta (`account_id`, `location_id`) → social_accounts (`id`, `location_id`) |
| platform | `social_platform` | Copiada da conta (as filas e o dispatcher não precisam de join) |
| format | `post_format` | |
| caption_override | text nulo | |
| options | jsonb | Opções da rede, validadas pelo schema da plataforma (sem segredo) |
| status | `post_target_status` | |
| status_changed_at | timestamptz | |
| run_at | timestamptz nulo | Horário previsto (UTC); nulo em `DRAFT` |
| next_attempt_at | timestamptz nulo | Em `RETRYING` |
| attempt | int | Padrão 0; +1 a cada reserva do dispatcher; chave `publish-<id>-<attempt>` |
| auto_retries | int | 0 a 5; zera na nova tentativa manual |
| queued_at, started_at, send_started_at, published_at | timestamptz nulo | Medição do atraso (AGE-05.4) e ponto sem volta do envio |
| lease_until | timestamptz nulo | Prazo do worker em `PUBLISHING`; vencido → `verify` |
| prepared_version | int nulo | Versão do post já preparada |
| publish_state_enc | text nulo | Estado do envio (container, `publish_id`, sessão de upload), JSON cifrado AES-256-GCM |
| external_id | text nulo | Id do post na rede |
| permalink | text nulo | |
| failure_reason | `post_failure_reason` nulo | |
| failure_message | text nulo | pt-BR, do shared; nunca o texto cru da rede |
| hold_reason | `post_hold_reason` nulo | Em `ON_HOLD` |
| created_at, updated_at | timestamptz | Único (`post_id`, `account_id`); índices parciais: `run_at` onde `status = 'SCHEDULED'`, `next_attempt_at` onde `RETRYING`, `lease_until` onde `PUBLISHING`, `queued_at` onde `QUEUED`; (`account_id`, `status`) |

Gatilho `post_targets_refresh_post` (`AFTER INSERT OR UPDATE OF status, run_at OR DELETE`, por linha): trava a linha do post (`FOR UPDATE`) e recalcula `posts.status` e `posts.scheduled_at` pela regra do design da spec 02; roda com os privilégios de quem mudou o destino, sob RLS. A trava serializa destinos do mesmo post mudados em paralelo: quem mexe em post e destinos na mesma transação trava o post primeiro.

CHECKs: `char_length(posts.caption) <= 65000`, `posts.version >= 1`, `post_targets.attempt >= 0`, `post_targets.auto_retries` entre 0 e 5.

Roles: `crm_app` com DML nas três; `crm_system` lê só `post_targets` (`id`, `location_id`, `account_id`, `platform`, `status`, `run_at`, `next_attempt_at`, `queued_at`, `lease_until`, `prepared_version`) e `posts` (`id`, `version`).

## Tabelas da spec 03 (Composer e calendário) — design aprovado

Extensão `pg_trgm` (índice da busca). Enum novo: `post_comment_status` (`PENDING`, `SENDING`, `RETRYING`, `PUBLISHED`, `FAILED`).

### posts — colunas novas
| Coluna | Tipo | Regra |
| --- | --- | --- |
| first_comment | text nulo | Primeiro comentário-base (Instagram e Facebook); CHECK `char_length <= 8000` |
| planned_at | timestamptz nulo | Dia e hora pretendidos do rascunho; ao agendar, recebe o mesmo horário. O calendário usa `coalesce(scheduled_at, planned_at)` |
| search_text | text, padrão `''` | Legenda-base e ajustes normalizados (minúsculas, sem acentos), gravados pelo service; índice GIN `gin_trgm_ops` |

Índice novo: (`location_id`, `planned_at`) parcial `scheduled_at IS NULL AND deleted_at IS NULL`.

### post_targets — mudanças
| Coluna | Tipo | Regra |
| --- | --- | --- |
| first_comment_override | text nulo | Comentário próprio do destino; CHECK `char_length <= 8000` |

Único (`id`, `location_id`), alvo da FK composta de `post_comments` (ADR-018).

### post_comments — classe Tenant · PK `target_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| target_id | uuid | FK composta (`target_id`, `location_id`) → post_targets (`id`, `location_id`), `ON DELETE CASCADE`; único (`target_id`, `location_id`), exigido pelo Prisma na relação 1:1 |
| location_id | uuid FK → locations | |
| platform | `social_platform` | CHECK `INSTAGRAM` ou `FACEBOOK` |
| status | `post_comment_status` | |
| attempt | int | Padrão 0 (CHECK ≥ 0); +1 a cada reserva; chave `comment-<targetId>-<attempt>` |
| auto_retries | int | 0 a 5 (CHECK) |
| next_attempt_at | timestamptz nulo | Em `PENDING` e `RETRYING` |
| lease_until | timestamptz nulo | Em `SENDING` |
| send_started_at | timestamptz nulo | Ponto sem volta do envio |
| external_id, permalink | text nulo | Id e link do comentário na rede |
| failure_message | text nulo | pt-BR, do shared |
| created_at, updated_at | timestamptz | Índices parciais: `next_attempt_at` onde `status IN ('PENDING','RETRYING')`; `lease_until` onde `SENDING` |

O texto do comentário não é copiado: vem de `first_comment_override ?? posts.first_comment` no envio (o motor bloqueia mudar os dois depois da publicação).

Roles: `crm_app` com DML em `post_comments`; `crm_system` lê só `post_comments` (`target_id`, `location_id`, `platform`, `status`, `next_attempt_at`, `lease_until`).

## Tabelas da spec 04 (Métricas e dashboard) — spec aprovada

Enums: `metric_stage` (`T1H`, `T24H`, `T7D`) · `metric_sync_error` (`PERMISSION_MISSING`, `AUTH`, `TEMPORARY`, `RATE_LIMITED`).

Todas classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`), com FKs compostas com `location_id` (ADR-018). Contagens com CHECK `>= 0`; nulo = a rede não oferece a métrica.

### post_metrics — classe Tenant · PK `target_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| target_id | uuid | FK composta (`target_id`, `location_id`) → post_targets (`id`, `location_id`), `ON DELETE CASCADE`; único (`target_id`, `location_id`) (relação 1:1 no Prisma) |
| location_id | uuid FK → locations | |
| stage | `metric_stage` nulo | Último marco coletado; nulo antes da primeira coleta |
| views, reach, likes, comments, shares, saves | int nulo | Último valor coletado |
| collected_at | timestamptz nulo | Horário do último valor |
| failures | int | Padrão 0; 0 a 5 (CHECK); zera a cada marco |
| next_attempt_at | timestamptz nulo | Espera da nova tentativa |
| last_error | `metric_sync_error` nulo | |
| done | boolean | Padrão `false`; `true` depois de T+7d ou com o post sumido na rede |
| created_at, updated_at | timestamptz | Índice parcial `next_attempt_at` onde `done = false` |

### post_metric_snapshots — classe Tenant · PK (`target_id`, `stage`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| target_id, location_id | uuid | FK composta → post_targets (`id`, `location_id`), `ON DELETE CASCADE` |
| stage | `metric_stage` | |
| collected_at | timestamptz | |
| views, reach, likes, comments, shares, saves | int nulo | |

### account_metrics_daily — classe Tenant · PK (`account_id`, `date`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| account_id, location_id | uuid | FK composta → social_accounts (`id`, `location_id`), `ON DELETE CASCADE` |
| date | date | `followers`: dia local (fuso da sub-conta) da coleta; `reach`/`views`: dia da Meta |
| followers, reach, views | int nulo | Upsert por coluna: a foto de seguidores não apaga o alcance do mesmo dia |
| collected_at | timestamptz | Índice (`location_id`, `date`) |

### metric_syncs — classe Tenant · PK `account_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| account_id, location_id | uuid | FK composta → social_accounts (`id`, `location_id`), `ON DELETE CASCADE`; único (`account_id`, `location_id`) |
| last_success_at | timestamptz nulo | Qualquer coleta da conta (post ou diária) que deu certo |
| next_run_at | timestamptz | Próxima coleta diária: 06:00 do dia seguinte no fuso da sub-conta |
| failures | int | Padrão 0; 0 a 5 (CHECK) |
| last_error | `metric_sync_error` nulo | Limpo no próximo sucesso |
| last_error_at | timestamptz nulo | |
| updated_at | timestamptz | Índice `next_run_at` |

### post_targets — índices novos
Parcial (`location_id`, `published_at`) onde `status = 'PUBLISHED'` (dashboard) e parcial (`published_at`) onde `status = 'PUBLISHED' AND platform IN ('INSTAGRAM','FACEBOOK','TIKTOK','YOUTUBE')` (sweep; as quatro redes desde a spec 10, migration `20261220000000_metricas_tiktok_youtube`).

Roles: `crm_app` com DML nas quatro; `crm_system` lê só `post_metrics` (`target_id`, `location_id`, `stage`, `next_attempt_at`, `done`), `metric_syncs` (`account_id`, `location_id`, `next_run_at`), e ganha `post_targets.published_at` e `social_accounts.platform`. Nada de valores de métricas, snapshots, linhas diárias nem `posts`.

## Tabelas da spec 06 (Loop inteligente) — spec aprovada

Enum novo: `post_import_mode` (`DRAFTS`, `SCHEDULE_READY`). Função `post_series_weekdays_valid(smallint[])` (imutável) usada no CHECK de `weekdays`.

Classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`), com FKs compostas com `location_id` (ADR-018). Recorrência materializada com post-modelo oculto (ADR-024).

### post_series — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`), alvo da FK de `posts.series_id` |
| location_id | uuid FK → locations | |
| template_post_id | uuid | FK composta (`template_post_id`, `location_id`) → posts, `ON DELETE CASCADE`; único (e único (`template_post_id`, `location_id`), exigido pelo Prisma na relação 1:1). O post-modelo oculto |
| weekdays | smallint[] | ISO 1 (seg) a 7 (dom), sem repetição, 1 a 7 itens (CHECK com a função acima) |
| minute_of_day | smallint | 0 a 1439 (CHECK): o horário local |
| starts_on | date | Dia local do primeiro horário |
| until_on | date nulo | Último dia local; nulo = sem fim; CHECK `until_on >= starts_on` |
| materialized_until | date | Último dia local já materializado |
| ended_at | timestamptz nulo | Série encerrada |
| created_by | uuid FK → users | Autor das ocorrências materializadas |
| created_at, updated_at | timestamptz | Índice parcial `materialized_until` onde `ended_at IS NULL` |

### post_imports — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| file_name | text | Sanitizado; 1 a 200 caracteres (CHECK) |
| mode | `post_import_mode` | |
| row_count, created_count, scheduled_count | int | CHECK ≥ 0 |
| created_by | uuid FK → users | |
| undone_at | timestamptz nulo | |
| created_at | timestamptz | Índice (`location_id`, `created_at desc`) |

### posts — colunas novas
| Coluna | Tipo | Regra |
| --- | --- | --- |
| series_id | uuid nulo | FK composta (`series_id`, `location_id`) → post_series, `ON DELETE SET NULL (series_id)` (no Prisma aparece como `NoAction`) |
| series_occurrence | timestamptz nulo | Instante previsto da ocorrência; único (`series_id`, `series_occurrence`) parcial onde `deleted_at IS NULL AND NOT is_series_template` (LOP-NF3). A ocorrência apagada sozinha o guarda (não volta, LOP-03.5); a apagada por "esta e as próximas" ou "encerrar" fica com `NULL` |
| is_series_template | boolean | Padrão `false`; o modelo oculto nunca aparece em listas, calendário, busca, conflitos, ações em massa nem estatísticas, e seus destinos ficam sempre `DRAFT` |
| import_id | uuid nulo | FK composta (`import_id`, `location_id`) → post_imports, `ON DELETE RESTRICT`; índice (`import_id`) |

Roles: `crm_app` com DML nas duas tabelas novas; `crm_system` lê só `post_series` (`id`, `location_id`, `materialized_until`, `until_on`, `ended_at`). Nada de `post_imports` nem das colunas novas de `posts`.

## Tabelas da spec 07 (Relatórios) — spec aprovada

Enums: `report_delivery_status` (`PENDING`, `SENT`, `FAILED`) · `report_delivery_kind` (`AUTO`, `MANUAL`).

Classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`).

### report_settings — classe Tenant · PK `location_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| location_id | uuid FK → locations | |
| enabled | boolean | Padrão `false` |
| recipients | text[] | Padrão `{}`; não nulo, 0 a 5 e-mails, todos em minúsculas; com `enabled`, ao menos 1 (CHECKs). `text[]` e não `citext[]`: o driver `pg` não converte arrays de `citext`. Nunca vão para logs (REL-04.6) |
| updated_by | uuid FK → users | |
| updated_at | timestamptz | |

### report_deliveries — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| month | date | Primeiro dia do mês do relatório (CHECK dia = 1) |
| kind | `report_delivery_kind` | |
| status | `report_delivery_status` | |
| attempts | int | Padrão 0; 0 a 3 (CHECK) |
| recipients_count | int | Quantos destinos (os e-mails não são copiados); CHECK ≥ 0 |
| sent_at, failed_at | timestamptz nulo | |
| requested_by | uuid FK → users nulo | Nulo em `AUTO` (CHECK `kind = 'MANUAL' OR requested_by IS NULL`); `ON DELETE SET NULL` |
| created_at, updated_at | timestamptz | Único parcial (`location_id`, `month`) onde `kind = 'AUTO'` (REL-04.2); índice (`location_id`, `created_at desc`) |

Roles: `crm_app` com DML nas duas; `crm_system` lê só `report_settings` (`location_id`, `enabled`) e `report_deliveries` (`location_id`, `month`, `kind`), nunca os e-mails nem a situação dos envios. `locations` já era legível pelo `crm_system` (privilégio padrão da fundação); a migration acrescenta o grant explícito de (`id`, `agency_id`, `timezone`, `status`), as colunas da varredura.

## Tabelas da spec 08 (Aprovação) — spec aprovada

Enums novos: `approval_mode` (`NONE`, `INTERNAL`, `CLIENT`, `INTERNAL_AND_CLIENT`) · `approval_status` (`NONE`, `PENDING_INTERNAL`, `PENDING_CLIENT`, `CHANGES_REQUESTED`, `APPROVED`) · `approval_action` (`SUBMIT`, `APPROVE`, `REQUEST_CHANGES`, `SEND_TO_CLIENT`, `CLIENT_APPROVE`, `CLIENT_REQUEST_CHANGES`, `AUTO_APPROVE`, `RESET`). `post_hold_reason` ganha `APPROVAL_PENDING` (trava no envio, ADR-026).

### locations — coluna nova
| Coluna | Tipo | Regra |
| --- | --- | --- |
| approval_mode | `approval_mode` | Padrão `NONE` (APR-01.1) |

### posts — colunas novas
| Coluna | Tipo | Regra |
| --- | --- | --- |
| approval_status | `approval_status` | Padrão `NONE`; do post inteiro (todas as redes) |
| approved_version | int nulo | Versão do post na última aprovação; CHECK `>= 1` |

Índice novo: (`location_id`, `approval_status`) parcial onde `approval_status <> 'NONE' AND deleted_at IS NULL`.

Classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`), com FKs compostas com `location_id` (ADR-018).

### post_approval_events — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| post_id, location_id | uuid | FK composta → posts (`id`, `location_id`), `ON DELETE CASCADE` |
| action | `approval_action` | |
| from_status, to_status | `approval_status` | |
| post_version | int | CHECK `>= 1` |
| user_id | uuid FK → users nulo | Nulo nas ações do cliente e do sistema; `ON DELETE SET NULL` |
| link_id | uuid nulo | FK composta (`link_id`, `location_id`) → approval_links, `ON DELETE RESTRICT`; preenchido exatamente nas ações `CLIENT_*`, que não têm `user_id` (CHECK) |
| comment | text nulo | ≤ 2.000 (CHECK); não vazio em `REQUEST_CHANGES` e `CLIENT_REQUEST_CHANGES` (CHECK) |
| created_at | timestamptz | Índices (`post_id`, `created_at`), (`link_id`) |

### approval_links — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`), alvo da FK de `post_approval_events.link_id` |
| location_id | uuid FK → locations | |
| token_hash | text único | SHA-256 do segredo (formato de token do ADR-017) |
| token_hint | text | Últimos 4 caracteres (CHECK de tamanho 4) |
| client_name | text nulo | 1 a 120 caracteres (CHECK) |
| from_date, to_date | date | Dias locais; `to_date - from_date` entre 0 e 61 (CHECK) |
| expires_at | timestamptz | Criação + 1 a 30 dias (conferido pelo service) |
| revoked_at | timestamptz nulo | |
| revoked_by | uuid FK → users nulo | `ON DELETE SET NULL` |
| last_viewed_at | timestamptz nulo | |
| created_by | uuid FK → users | |
| created_at | timestamptz | Índice (`location_id`, `created_at desc`) |

Roles: `crm_app` com DML nas duas tabelas e nas colunas novas; `crm_system` não lê nada novo (a trava fica no worker, com RLS): sem acesso às duas tabelas nem às colunas novas de `posts`; `locations` segue legível inteira pelo privilégio padrão da fundação.

## Tabelas da spec 09 (Notificações) — spec aprovada

Enums: `notification_kind` (`APPROVAL_REQUESTED`, `APPROVAL_APPROVED`, `APPROVAL_CHANGES_REQUESTED`, `CLIENT_APPROVED`, `CLIENT_CHANGES_REQUESTED`, `APPROVAL_HELD`, `POST_FAILED`, `ACCOUNT_NEEDS_REAUTH`, `ACCOUNT_EXPIRING`, `INVITE_ACCOUNTS_CONNECTED`, `REPORT_FAILED`) · `notification_group` (`APPROVAL`, `PUBLISHING`, `CONNECTIONS`, `REPORTS`). Função `notification_groups_distinct(notification_group[])` (imutável) usada no CHECK de `email_disabled`.

Classe Agência (`ENABLE` + `FORCE`, política por `app.agency_id`). A política isola a agência; a pessoa é filtrada pelo service (`user_id` da sessão), como em `users` (NOT-05.1), e a lista respeita o acesso atual às sub-contas (NOT-01.6).

### notifications — classe Agência
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| agency_id | uuid | |
| user_id | uuid FK → users | `ON DELETE CASCADE` |
| location_id | uuid | FK composta (`location_id`, `agency_id`) → locations (`id`, `agency_id`), `ON DELETE CASCADE` |
| kind | `notification_kind` | |
| data | jsonb | Só ids, nomes de exibição, trecho (≤ 140) e números (`NotificationDataSchemas` do shared); nunca e-mails nem tokens (NOT-05.4) |
| dedupe_key | text | Chave do evento sufixada por pessoa (ex.: `approval-event:<eventId>`, `held:<targetId>:<runAt>`); único (`user_id`, `dedupe_key`) |
| read_at | timestamptz nulo | |
| created_at | timestamptz | Índices: (`user_id`, `created_at desc`); parcial (`user_id`) onde `read_at IS NULL` (NOT-NF1); (`created_at`) para a limpeza de 90 dias |

### notification_preferences — classe Agência · PK `user_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| user_id | uuid FK → users | `ON DELETE CASCADE` |
| agency_id | uuid | |
| email_disabled | `notification_group`[] | Padrão `{}`; não nulo e sem repetição (CHECK com a função acima) |
| updated_at | timestamptz | |

Sem linha = todos os e-mails ligados (NOT-04.1).

Roles: `crm_app` com DML nas duas; `crm_system` sem acesso (`REVOKE` do privilégio padrão). A limpeza roda no worker, por agência, com RLS; o scheduler só lê `agencies.id`, que o `crm_system` já lia.

## Tabelas da spec 11 (Filas evergreen) — spec aprovada

Função `queue_slots_valid(int[])` (imutável) usada no CHECK de `slots`: 1 a 28 itens, uma dimensão, sem repetição nem nulos, cada um entre 0 e 10079.

Classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`), com FKs compostas com `location_id` (ADR-018). Horários materializados e item como post-modelo oculto, reaproveitando `posts.is_series_template` (ADR-027).

### content_queues — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`), alvo das FKs de `content_queue_items` e `posts.queue_id` |
| location_id | uuid FK → locations | |
| name | text | 1 a 60 caracteres (CHECK); único (`location_id`, `lower(name)`) (`content_queues_location_id_lower_name_key`) |
| slots | int[] | Minuto da semana local: (dia ISO − 1) × 1440 + minuto do dia; CHECK `slots IS NOT NULL AND queue_slots_valid(slots)` |
| recycle | boolean | Padrão `true` |
| min_repeat_days | smallint | 7 a 365 (CHECK), padrão 30 |
| prioritize_new | boolean | Padrão `true` |
| paused_at | timestamptz nulo | |
| filled_at | timestamptz nulo | Último preenchimento concluído |
| created_by | uuid FK → users | |
| created_at, updated_at | timestamptz | Índice (`location_id`, `created_at`) |

### content_queue_items — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`), alvo da FK de `posts.queue_item_id` |
| location_id | uuid FK → locations | |
| queue_id | uuid | FK composta (`queue_id`, `location_id`) → content_queues, `ON DELETE CASCADE` |
| template_post_id | uuid | FK composta (`template_post_id`, `location_id`) → posts, `ON DELETE CASCADE`; único (e único (`template_post_id`, `location_id`), exigido pelo Prisma na relação 1:1). O post-modelo oculto (`is_series_template = true`, destinos sempre `DRAFT`) |
| position | int | ≥ 0 (CHECK); ordem na fila, reescrita inteira ao reordenar |
| created_by | uuid FK → users | Autor dos posts criados com o item |
| created_at, updated_at | timestamptz | Índice (`queue_id`, `position`) |

### posts — colunas novas
| Coluna | Tipo | Regra |
| --- | --- | --- |
| queue_id | uuid nulo | FK composta (`queue_id`, `location_id`) → content_queues, `ON DELETE SET NULL (queue_id)` (no Prisma aparece como `NoAction`) |
| queue_item_id | uuid nulo | FK composta (`queue_item_id`, `location_id`) → content_queue_items, `ON DELETE SET NULL (queue_item_id)` (no Prisma aparece como `NoAction`) |
| queue_slot_at | timestamptz nulo | Instante do horário; único (`queue_id`, `queue_slot_at`) parcial onde `queue_id IS NOT NULL AND queue_slot_at IS NOT NULL`, **inclusive apagados**: o horário pulado fica reservado (FIL-03.8) e dois preenchimentos não duplicam (FIL-NF2); o replanejamento libera o horário gravando `NULL`. Índice (`queue_item_id`, `queue_slot_at`) |

O uso de um item = posts não apagados com o `queue_item_id` dele (planejados ou já enviados); não há contador gravado.

Roles: `crm_app` com DML nas duas tabelas novas e nas colunas novas; `crm_system` lê só `content_queues` (`id`, `location_id`, `paused_at`, `filled_at`) (`REVOKE` do privilégio padrão); nada de `content_queue_items` nem das colunas novas de `posts`.

## Tabelas da spec 12 (Categorias e tags) — spec aprovada

Enum novo: `category_color` (`SLATE`, `RED`, `ORANGE`, `AMBER`, `GREEN`, `TEAL`, `BLUE`, `PURPLE`).

Classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`), com FKs compostas com `location_id` (ADR-018). A origem do post não é gravada: sai de `queue_id`, `series_id` e `import_id` (ADR-028). Categoria e tags são marcação fora de `posts.version`.

### post_categories — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`), alvo da FK de `posts.category_id` |
| location_id | uuid FK → locations | |
| name | text | 1 a 40 caracteres (CHECK) |
| name_key | text | `labelKey(name)` do shared (minúsculas, sem acentos, espaços colapsados), gravada pelo service; não vazia (CHECK); único (`location_id`, `name_key`) |
| color | `category_color` | |
| archived_at | timestamptz nulo | |
| created_by | uuid FK → users | |
| created_at, updated_at | timestamptz | |

### post_tags — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`), alvo da FK de `post_tag_links` |
| location_id | uuid FK → locations | |
| name | text | 1 a 40 caracteres e sem `#` inicial (CHECK) |
| name_key | text | Como acima; não vazia (CHECK); único (`location_id`, `name_key`) |
| created_at, updated_at | timestamptz | |

### post_tag_links — classe Tenant · PK (`post_id`, `tag_id`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| post_id | uuid | FK composta (`post_id`, `location_id`) → posts, `ON DELETE CASCADE` |
| tag_id | uuid | FK composta (`tag_id`, `location_id`) → post_tags, `ON DELETE CASCADE`; índice (`tag_id`) |
| location_id | uuid FK → locations | |

Teto de 10 tags por post conferido no service (na transação, com o post travado).

### posts — coluna nova
| Coluna | Tipo | Regra |
| --- | --- | --- |
| category_id | uuid nulo | FK composta (`category_id`, `location_id`) → post_categories, `ON DELETE SET NULL (category_id)` (no Prisma aparece como `NoAction`); índice (`location_id`, `category_id`) |

Roles: `crm_app` com DML nas três tabelas novas e na coluna nova; `crm_system` sem acesso (`REVOKE ALL` do privilégio padrão nas três; `posts.category_id` fica fora dos grants por coluna).

## Tabelas da spec 13 (Metas e alertas) — spec aprovada

Enum novo: `goal_metric` (`POSTS`, `REACH`, `ENGAGEMENT_RATE`, `FOLLOWER_GROWTH`). `notification_kind` ganha `NO_POSTS_SCHEDULED`, `ENGAGEMENT_DROP` e `GOALS_BEHIND`; `notification_group` ganha `ALERTS` (`ALTER TYPE … ADD VALUE`).

Classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`). Alertas sem estado gravado: a repetição é contida pela `dedupe_key` da notificação, com o período (ADR-029).

### location_goals — classe Tenant · PK (`location_id`, `metric`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| location_id | uuid FK → locations | |
| metric | `goal_metric` | Uma meta por indicador |
| target | numeric(14,4) | CHECK `> 0`; mínimo, máximo e casas de cada indicador no zod (`GOAL_LIMITS`); Taxa de engajamento em percentual (`3` = 3%) |
| updated_by | uuid FK → users | |
| updated_at | timestamptz | |

### location_alert_settings — classe Tenant · PK `location_id`
Sem linha = padrões (`ALERT_DEFAULTS`: os três ligados, N = 5, X = 30).
| Coluna | Tipo | Regra |
| --- | --- | --- |
| location_id | uuid FK → locations | |
| no_posts_enabled | boolean | Padrão `true` |
| no_posts_days | smallint | Padrão 5; CHECK 1 a 14 |
| engagement_drop_enabled | boolean | Padrão `true` |
| engagement_drop_pct | smallint | Padrão 30; CHECK 10 a 90 |
| goals_behind_enabled | boolean | Padrão `true` |
| updated_by | uuid FK → users | |
| updated_at | timestamptz | |

Roles: `crm_app` com DML nas duas; `crm_system` sem acesso (`REVOKE ALL` do privilégio padrão). A varredura dos alertas só lê `locations` (`id`, `agency_id`, `timezone`, `status`), que o `crm_system` já lia.

## Tabelas da spec 14 (Conector MCP) — spec aprovada

Enum novo: `mcp_token_kind` (`ACCESS`, `REFRESH`). Servidor de autorização próprio e conexão única da agência (ADR-030). Códigos e tokens guardados só como HMAC (MCP-01.6), nunca o valor.

`users` ganha único (`id`, `agency_id`), alvo da FK composta de `mcp_authorizations` (quem autoriza é da agência da autorização).

### mcp_clients — classe Sistema
Registro dinâmico (RFC 7591): o cliente não é de ninguém até a autorização. Acessada só pelo módulo `mcp-auth`; sem `agency_id`.
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| client_id | text único | Público e aleatório: o `client_id` do OAuth |
| client_name | text | 1 a 100 caracteres (CHECK), saneado pelo shared (`sanitizeMcpClientName`) |
| redirect_uris | text[] | 1 a 5, uma dimensão, sem nulos (CHECK); todos da lista permitida do shared (`isAllowedMcpRedirectUri`, conferida no service) |
| token_endpoint_auth_method | text | `none` ou `client_secret_post` (CHECK) |
| client_secret_hash | text nulo | HMAC; presente exatamente em `client_secret_post` (CHECK) |
| created_at | timestamptz | Índice (`created_at`) para a limpeza dos órfãos (7 dias sem autorização) |
| last_used_at | timestamptz nulo | |

### mcp_authorizations — classe Agência
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `agency_id`), alvo das FKs compostas de `mcp_auth_codes` e `mcp_tokens` |
| agency_id | uuid FK → agencies | `ON DELETE RESTRICT` |
| user_id | uuid | Quem autorizou (OWNER ou ADMIN, conferido no service); FK composta (`user_id`, `agency_id`) → users (`id`, `agency_id`), `ON DELETE CASCADE` |
| client_id | uuid FK → mcp_clients (`id`) | Não é o `client_id` público; `ON DELETE RESTRICT` (a limpeza dos órfãos nunca leva uma conexão); índice (`client_id`) |
| scopes | text[] | Padrão `{crm}`; não nulo, ao menos um, só `crm` (CHECK) |
| created_at | timestamptz | |
| last_used_at | timestamptz nulo | Gravado no máximo uma vez por minuto |
| revoked_at | timestamptz nulo | Revogada: os tokens deixam de valer na hora (MCP-01.7) |

Índices: (`user_id`, `created_at desc`) e (`agency_id`, `created_at desc`) (lista de Agência → Integrações).

### mcp_auth_codes — classe Sistema
Achado pelo HMAC na troca por token, antes de saber a agência; acessada só pelo módulo `mcp-auth`.
| Coluna | Tipo | Regra |
| --- | --- | --- |
| code_hash | text PK | HMAC do código |
| authorization_id | uuid | FK composta (`authorization_id`, `agency_id`) → mcp_authorizations (`id`, `agency_id`), `ON DELETE CASCADE`; índice |
| agency_id | uuid | Desnormalizado: o `mcp-auth` entra no contexto da agência antes de ler a autorização com RLS |
| code_challenge | text | PKCE `S256`: base64url de 43 caracteres (CHECK) |
| redirect_uri | text | Igual ao do pedido; a troca exige o mesmo (MCP-01.4) |
| resource | text | RFC 8707 |
| expires_at | timestamptz | Criação + 10 min; CHECK `expires_at > created_at`; índice para a limpeza |
| used_at | timestamptz nulo | Uso único |
| created_at | timestamptz | |

### mcp_tokens — classe Sistema
Achado pelo HMAC em cada chamada do conector, antes de saber a agência; acessada só pelo módulo `mcp-auth`.
| Coluna | Tipo | Regra |
| --- | --- | --- |
| token_hash | text PK | HMAC do token |
| authorization_id | uuid | FK composta (`authorization_id`, `agency_id`) → mcp_authorizations (`id`, `agency_id`), `ON DELETE CASCADE`; índice |
| agency_id | uuid | Desnormalizado, como em `mcp_auth_codes` |
| kind | `mcp_token_kind` | Acesso (1 h) ou renovação (30 dias) |
| family_id | uuid | Cadeia de renovação: o reuso de uma renovação usada revoga a família e a autorização (MCP-01.5); índice |
| expires_at | timestamptz | CHECK `expires_at > created_at`; índice para a limpeza |
| used_at | timestamptz nulo | Só em `REFRESH` (CHECK): renovação já trocada |
| created_at | timestamptz | |

RLS: `ENABLE` + `FORCE` em `mcp_authorizations` com política por `app.agency_id`. As três tabelas de Sistema seguem `refresh_tokens` (sem RLS); `mcp_auth_codes` e `mcp_tokens` têm `agency_id` e constam da lista justificada do teste `rls-coverage`.

Roles: `crm_app` com DML nas quatro; `crm_system` sem acesso (`REVOKE ALL` do privilégio padrão). A limpeza diária roda no worker.

## Tabelas da spec 15 (Histórico das redes) — spec aprovada

Enum novo: `history_import_status` (`QUEUED`, `RUNNING`, `DONE`, `PARTIAL`, `FAILED`, `CANCELED`). `metric_stage` ganha `IMPORT` (`ALTER TYPE … ADD VALUE`): a foto das métricas no dia da importação; não é marco da escada (post com menos de 7 dias segue até T+7d, HIS-03.2).

Post nativo (publicado direto na rede e importado) é um post comum com a marca `native` (ADR-031); a origem `NATIVE` é deduzida, não gravada (ADR-028).

### history_imports — classe Tenant
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| account_id | uuid | FK composta (`account_id`, `location_id`) → social_accounts (`id`, `location_id`), `ON DELETE CASCADE`; índice (`account_id`) |
| status | `history_import_status` | Padrão `QUEUED`; único parcial (`account_id`) onde `status IN ('QUEUED','RUNNING')` (`history_imports_account_active_key`, HIS-01.4) |
| since | date | Primeiro dia local do período pedido |
| auto | boolean | Padrão `false`; `true` na importação automática ao conectar |
| cursor | text nulo | Cursor da rede (não é segredo); a retomada continua dele (HIS-NF2) |
| posts_found, posts_imported, posts_skipped, days_imported | int | Padrão 0; CHECK `>= 0` |
| attempts | int | Padrão 0; 0 a 5 (CHECK) |
| failure_message | text nulo | pt-BR, do shared; nunca o texto cru da rede |
| requested_by | uuid FK → users | |
| created_at, started_at, finished_at, updated_at | timestamptz | `started_at` e `finished_at` nulos; índice (`location_id`, `created_at desc`) |

### posts — coluna nova
| Coluna | Tipo | Regra |
| --- | --- | --- |
| native | boolean | Padrão `false`; CHECK `posts_native_check`: nativo não tem `series_id`, `queue_id`, `import_id` nem `is_series_template`. Somente leitura no service (`assertNotNative`, 409 `POST_NATIVE_READ_ONLY`) |

### post_targets — índice novo
Único parcial (`account_id`, `external_id`) onde `external_id IS NOT NULL` (`post_targets_account_external_key`, HIS-02.2, HIS-NF2): um post da rede entra uma vez por conta, seja publicado pelo sistema ou importado. A migration confere duplicados antes de criar o índice e falha com mensagem clara, sem apagar nada.

### assets — coluna nova
| Coluna | Tipo | Regra |
| --- | --- | --- |
| imported | boolean | Padrão `false`; `true` na capa de post nativo (até 2 MB). As listas de Mídia, o `listar_midia` e a escolha de mídia no composer filtram `imported = false` |

### metric_syncs — coluna nova
| Coluna | Tipo | Regra |
| --- | --- | --- |
| native_seen_at | timestamptz nulo | `published_at` do post nativo mais recente conhecido (detecção diária, HIS-04.1) |

Roles: `crm_app` com DML em `history_imports` e nas colunas novas (privilégios padrão); `crm_system` lê só `history_imports` (`id`, `location_id`, `status`, `updated_at`), para reenfileirar importações `RUNNING` paradas há mais de 15 min (HIS-NF2), com `REVOKE ALL` do privilégio padrão. As colunas novas de `posts`, `post_targets` e `metric_syncs` ficam fora dos grants por coluna do `crm_system`; `assets` segue legível pelo privilégio padrão da fundação.

## Tabelas da spec 16 (Posts em colaboração) — spec aprovada

Enum novo: `collab_invite_status` (`PENDING`, `ACCEPTED`, `DECLINED`, `UNKNOWN`).

Classe Tenant (`ENABLE` + `FORCE`, política por `app.location_id`), com FK composta com `location_id` (ADR-018). Antes de publicar, os colaboradores vivem só em `post_targets.options.collaborators` (validados pelo shared); a tabela guarda o status de cada convite lido depois da publicação, junto da coleta de métricas (COL-03.1).

### post_collaborators — classe Tenant · PK (`target_id`, `username`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| target_id | uuid | FK composta (`target_id`, `location_id`) → post_targets (`id`, `location_id`), `ON DELETE CASCADE` |
| location_id | uuid FK → locations | `ON DELETE RESTRICT`, como nas outras tabelas |
| username | text | @ do Instagram sem o `@`: 1 a 30 caracteres, só `[a-z0-9._]` (minúsculas), sem ponto no início ou no fim nem ponto duplo (CHECK `post_collaborators_username_check`, regra de COL-01.2) |
| status | `collab_invite_status` | `UNKNOWN` quando o @ não veio na resposta da rede |
| checked_at | timestamptz | Horário da última leitura |

O filtro "Em colaboração" usa `jsonb_array_length(options->'collaborators') > 0` em `post_targets`; o índice parcial (`location_id`) onde há colaboradores só entra se a medição pedir.

Roles: `crm_app` com DML; `crm_system` sem acesso (`REVOKE ALL` do privilégio padrão). A leitura dos convites roda no worker, com RLS.

## Changelog

| Data | Mudança |
| --- | --- |
| 30/11/2026 | Versão inicial (spec 00). |
| 30/11/2026 | Tarefa 5 (migrations `20261130000000_roles_and_rls` e `20261130000100_fundacao`): `auth_lockouts.window_started_at` (janela de 15 min do FND-02.5); FK composta `location_users → locations (id, agency_id)`; índice parcial do nome único entre ativas, sem diferenciar maiúsculas; extensão `citext`. `users` fica sem RLS por decisão (classe Sistema) e consta da lista justificada do teste `rls-coverage`. |
| 07/12/2026 | Spec 01 (design aprovado em 07/12/2026): `social_grants`, `social_accounts`, `social_account_claims` (classe Agência, unicidade da conta externa na agência), `social_connect_invites`, `social_account_notices` e sete enums. A migration entra na tarefa de schema da spec 01, depois da aprovação. |
| 08/12/2026 | Spec 01, tarefa 2 (migration `20261208000000_conexoes`), aprovado pelo usuário: referências entre as tabelas de conexões compostas com `location_id`; `crm_system` também lê `social_grants.auth_provider` (a janela de renovação depende do provedor); `CHECK` de pelo menos uma rede no convite. |
| 09/12/2026 | Spec 02 (design em revisão): `posts`, `post_media`, `post_targets`, cinco enums e o gatilho `post_targets_refresh_post`; único (`id`, `location_id`) em `assets`; medidas de `assets` preenchidas pela medição (ADR-021). A migration entra na tarefa de schema da spec 02, depois da aprovação. |
| 10/12/2026 | Spec 02, tarefa 2 (migration `20261210000000_motor`): índice em `post_media.asset_id`; CHECKs de legenda, versão, tentativas e posição; o gatilho trava a linha do post antes de agregar (destinos do mesmo post em transações concorrentes). |
| 14/12/2026 | Spec 03 (design em revisão): `posts.first_comment`, `planned_at`, `search_text` (extensão `pg_trgm`), `post_targets.first_comment_override`, único (`id`, `location_id`) em `post_targets`, tabela `post_comments` e enum `post_comment_status`. A migration entra na tarefa de schema da spec 03, depois da aprovação. |
| 14/12/2026 | Spec 03, tarefa 2 (migration `20261214000000_composer`): extensão `pg_trgm`; único (`target_id`, `location_id`) em `post_comments` (o Prisma exige na relação 1:1 com FK composta); CHECK `attempt >= 0` em `post_comments`; `search_text` dos posts existentes preenchido na migration com `translate` das letras acentuadas e `lower` (sem `unaccent`), e pelo service dali em diante. |
| 14/12/2026 | Spec 04, tarefa 2 (migration `20261215000000_metricas`): `post_metrics`, `post_metric_snapshots`, `account_metrics_daily`, `metric_syncs`, enums `metric_stage` e `metric_sync_error`, índices parciais de `published_at` em `post_targets`; CHECKs de contagens não negativas e de falhas (0 a 5); único (`target_id`, `location_id`) e (`account_id`, `location_id`) exigidos pelo Prisma nas relações 1:1; `crm_system` lê `post_targets.published_at` e `social_accounts.platform`. |
| 14/12/2026 | Spec 06, tarefa 2 (migration `20261216000000_loop`): `post_series`, `post_imports`, enum `post_import_mode`, colunas de série e importação em `posts`, único parcial (`series_id`, `series_occurrence`), CHECKs (dias sem repetição por função imutável, minuto do dia, `until_on >= starts_on`, nome do arquivo, contagens); `template_post_id` com `ON DELETE CASCADE` e `import_id` com `ON DELETE RESTRICT` (a spec não fixava as ações); `crm_system` lê só ids e datas de `post_series`. |
| 15/12/2026 | Spec 06, tarefa 4 (sem migration): regra de uso de `posts.series_occurrence` nas ocorrências apagadas. |
| 15/12/2026 | Spec 07, tarefa 2 (migration `20261217000000_relatorios`): `report_settings`, `report_deliveries`, enums `report_delivery_status` e `report_delivery_kind`; `recipients` como `text[]` em minúsculas (CHECK) no lugar de `citext[]`, que o driver `pg` devolve como texto cru; CHECKs de destinos (0 a 5, ≥ 1 ligado, lista não nula), tentativas (0 a 3), `recipients_count >= 0`, mês pelo dia 1 e `requested_by` só em `MANUAL`; único parcial do envio `AUTO` por sub-conta e mês; `requested_by` com `ON DELETE SET NULL` (a spec não fixava a ação); `crm_system` lê só `report_settings` (`location_id`, `enabled`), `report_deliveries` (`location_id`, `month`, `kind`) e ganha o grant explícito de `locations` (`id`, `agency_id`, `timezone`, `status`). |
| 15/12/2026 | Spec 08, tarefa 2 (migration `20261218000000_aprovacao`): `post_approval_events`, `approval_links`, enums `approval_mode`, `approval_status` e `approval_action`, `post_hold_reason` + `APPROVAL_PENDING`, `locations.approval_mode`, `posts.approval_status`/`approved_version` e índice parcial; além da seção 3.3: CHECK de link só (e sempre) nas ações do cliente e sem usuário nelas, `post_version >= 1`, `approved_version >= 1`, `token_hint` de 4 caracteres, nome do cliente não vazio; índice em `post_approval_events.link_id`; ações das FKs que a spec não fixava (`link_id` `RESTRICT`, `user_id` e `revoked_by` `SET NULL`); `crm_system` sem nada novo. |
| 15/12/2026 | Spec 09, tarefa 2 (migration `20261219000000_notificacoes`): `notifications` e `notification_preferences` (classe Agência), enums `notification_kind` e `notification_group`; FK composta (`location_id`, `agency_id`) → locations e `user_id` → users, ambas `ON DELETE CASCADE`; único (`user_id`, `dedupe_key`); índices (`user_id`, `created_at desc`), parcial (`user_id`) das não lidas e (`created_at`); CHECK de `email_disabled` não nulo e sem repetição pela função imutável `notification_groups_distinct`; `crm_system` sem acesso às duas. |
| 15/12/2026 | Spec 10, tarefa 1 (migration `20261220000000_metricas_tiktok_youtube`): o índice parcial do sweep `post_targets_metrics_published_at_idx` passa a cobrir Instagram, Facebook, TikTok e YouTube (`DROP INDEX` + `CREATE INDEX` com o mesmo nome, sem perda de dado); sem tabela, RLS nem grant novo. |
| 16/12/2026 | Spec 11, tarefa 2 (migration `20261221000000_filas`): `content_queues` e `content_queue_items` (classe Tenant), função imutável `queue_slots_valid`, colunas `queue_id`, `queue_item_id` e `queue_slot_at` em `posts` com FKs compostas `ON DELETE SET NULL` por coluna; único (`location_id`, `lower(name)`), único parcial (`queue_id`, `queue_slot_at`) que inclui os apagados, índices (`location_id`, `created_at`), (`queue_id`, `position`) e (`queue_item_id`, `queue_slot_at`); além da seção 3.2: `slots` como `int[]` com CHECK de uma dimensão e sem nulos, CHECK do nome (1 a 60), `ON DELETE` das FKs para `users` e `locations` como nas outras tabelas (`RESTRICT`); `crm_system` lê só (`id`, `location_id`, `paused_at`, `filled_at`) de `content_queues`. |
| 17/12/2026 | Spec 12, tarefa 2 (migration `20261222000000_categorias`): `post_categories`, `post_tags`, `post_tag_links` (classe Tenant), enum `category_color`, `posts.category_id` com FK composta `ON DELETE SET NULL (category_id)` e índice (`location_id`, `category_id`); únicos (`id`, `location_id`) e (`location_id`, `name_key`); além da seção 3.2: CHECK de `name_key` não vazia, `ON DELETE` das FKs para `users` e `locations` como nas outras tabelas (`RESTRICT`); `crm_system` sem acesso às três. |
| 17/12/2026 | Spec 13, tarefa 2 (migration `20261223000000_metas`): `location_goals` e `location_alert_settings` (classe Tenant), enum `goal_metric`, `notification_kind` + `NO_POSTS_SCHEDULED`, `ENGAGEMENT_DROP`, `GOALS_BEHIND` e `notification_group` + `ALERTS` (`ADD VALUE` na transação da migration, sem usar os valores nela); CHECKs de alvo positivo, N de 1 a 14 e X de 10 a 90; FKs para `locations` e `users` com `ON DELETE RESTRICT`, como nas outras tabelas (a spec não fixava); `crm_system` sem acesso às duas. |
| 21/12/2026 | Spec 14, tarefa 2 (migration `20261224000000_mcp`): `mcp_clients`, `mcp_authorizations` (classe Agência), `mcp_auth_codes`, `mcp_tokens` e enum `mcp_token_kind`; além da seção 3.2: `agency_id` desnormalizado em `mcp_auth_codes` e `mcp_tokens` com FK composta para a autorização (o guard acha a linha pelo HMAC e precisa da agência para ler a autorização com RLS), por isso as duas entram na lista justificada do `rls-coverage`; único (`id`, `agency_id`) em `users` e FK composta de quem autorizou; `client_id` da autorização com `ON DELETE RESTRICT`; `created_at` em `mcp_auth_codes`; índices (`agency_id`, `created_at desc`), (`client_id`), (`family_id`) e de `expires_at`; CHECKs de nome, endereços, método e segredo do cliente, escopo `crm`, desafio `S256`, validades e `used_at` só em `REFRESH`; `crm_system` sem acesso às quatro. |
| 22/12/2026 | Spec 15, tarefa 2 (migration `20261225000000_historico`): `history_imports` (classe Tenant), enum `history_import_status`, `metric_stage` + `IMPORT` (sem usar o valor na migration), `posts.native` com CHECK `posts_native_check`, único parcial `post_targets (account_id, external_id)` precedido de conferência de duplicados (`RAISE EXCEPTION`, nada é apagado), `assets.imported`, `metric_syncs.native_seen_at`; além da seção 4.3: padrões (`status` `QUEUED`, `auto` `false`, contadores e tentativas 0), índice (`account_id`) para a FK em cascata, `requested_by` e `location_id` com `ON DELETE RESTRICT`, como nas outras tabelas; `crm_system` lê só (`id`, `location_id`, `status`, `updated_at`) de `history_imports`. ADR-031. |
| 23/12/2026 | Spec 16, tarefa 2 (migration `20261226000000_colaboracao`): `post_collaborators` (classe Tenant) e enum `collab_invite_status`; PK (`target_id`, `username`), FK composta com `post_targets` `ON DELETE CASCADE`, `location_id` com `ON DELETE RESTRICT` (a spec não fixava), CHECK do @ pelo regex de COL-01.2 em minúsculas; sem índice de jsonb por enquanto; `crm_system` sem acesso. |
