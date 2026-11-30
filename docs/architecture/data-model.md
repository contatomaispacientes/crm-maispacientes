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

## Changelog

| Data | Mudança |
| --- | --- |
| 30/11/2026 | Versão inicial (spec 00). |
| 30/11/2026 | Tarefa 5 (migrations `20261130000000_roles_and_rls` e `20261130000100_fundacao`): `auth_lockouts.window_started_at` (janela de 15 min do FND-02.5); FK composta `location_users → locations (id, agency_id)`; índice parcial do nome único entre ativas, sem diferenciar maiúsculas; extensão `citext`. `users` fica sem RLS por decisão (classe Sistema) e consta da lista justificada do teste `rls-coverage`. |
