# 03 — Composer e calendário · Design

> Status: **Aprovado** · 14/12/2026 · Implementa: `CMP-01` … `CMP-11`, `CMP-NF1` … `CMP-NF6` · Depende de: design das specs 00, 01 e 02 · ADR novo: [ADR-022](../../architecture/decisions/ADR-022-calendario-proprio-com-dnd-kit.md)

## Visão geral

A spec é quase toda de front, sobre a API do motor (spec 02). No servidor entram quatro coisas: a consulta do calendário (com contagem por dia e conflitos), a busca pela legenda, as ações em massa e o primeiro comentário no Instagram e no Facebook.

```
apps/web/src/features/posts/
├── calendar/
│   ├── calendar-page.tsx         barra (visão, período, filtros, fuso) + visão ativa       (CMP-01, 03)
│   ├── calendar-url.ts           estado ⇄ URL (zod com .catch por campo) + última visão   (CMP-01.4, 03.3, 03.4)
│   ├── month-view.tsx            grade do mês, "+N", contagem por dia, clique no dia       (CMP-01.1, 02.3, 02.4, 08.2)
│   ├── time-grid-view.tsx        Semana e Dia: grade de horas, clique no horário           (CMP-01.2, 08.1)
│   ├── list-view.tsx             tabela paginada + seleção + barra de ações em massa       (CMP-01.5, 10)
│   ├── post-card.tsx             card + prévia ao passar o cursor/foco                     (CMP-02.1, 02.2, 02.5, 02.6)
│   ├── calendar-dnd.tsx          @dnd-kit: soltar = reagendar, Desfazer, anúncios pt-BR    (CMP-09)
│   └── move-dialog.tsx           "Mover para…" pelo teclado                                (CMP-09.6)
├── composer/
│   ├── composer-page.tsx         /posts/novo e /posts/:postId; formulário + prévia         (CMP-04, 06, 07)
│   ├── composer-form.ts          estado do formulário ⇄ CreatePostBody/UpdatePostBody      (CMP-04.3, 06.7, 11.1)
│   ├── account-picker.tsx        contas com busca, todas, limpar, status e "Reconectar"    (CMP-04.2)
│   ├── network-tabs.tsx          "Personalizar por rede": legenda, comentário e opções     (CMP-04.3, 11.1)
│   ├── media-field.tsx           biblioteca + envio + ordem                                (CMP-04.4)
│   ├── issues.ts                 validateTarget/validateComment ao vivo + erros do servidor (CMP-04.5–04.7, 11.2, 11.5)
│   ├── schedule-dialog.tsx       dia (grade do mês pequena) + hora 24 h + fuso             (CMP-06.2, 06.3)
│   ├── targets-panel.tsx         status de cada destino e do comentário, ações             (CMP-07, 11.4, 11.6)
│   └── previews/                 instagram · facebook · tiktok · youtube                   (CMP-05)
└── posts-api.ts                  + calendar · ids · conflicts · bulk

apps/server/src/
├── modules/posts/
│   ├── posts.service.ts          + plannedAt, firstComment, searchText, filtro q/accountIds (CMP-03.2, 08, 11.1)
│   ├── calendar.service.ts       itens do intervalo, contagem por dia, conflitos           (CMP-01, 02.4, 02.5)
│   ├── bulk.service.ts           adiar · cancelar · apagar, post a post                    (CMP-10)
│   ├── post-validation.ts        + comentário (tamanho e permissão)                        (CMP-11.2, 11.5)
│   └── comment.service.ts        reserva, envio, verificação, novas tentativas             (CMP-11.3, 11.4, 11.6, 11.7)
├── modules/scheduling/dispatcher.ts   + comentários vencidos e prazos vencidos             (CMP-11.3, NF6)
└── integrations/social/publishers/    + publishComment · verifyComment (Instagram, Facebook, fake)

packages/shared/src/
├── date.ts                       partes no fuso, de partes para instante, deslocar, semana (CMP-01, 09.1, 10.2)
├── post-rules.ts                 + COMMENT_RULES e validateComment                         (CMP-11.2)
├── social.ts                     + COMMENT_SCOPES                                          (CMP-11.5)
└── schemas/posts.ts              + calendário, ids, conflitos, massa, comentário           (todas)
```

O status de cada destino continua sendo do motor. O primeiro comentário tem um ciclo próprio, numa tabela à parte, e **nunca muda o status do destino** (CMP-11.4):

```
destino PUBLISHED com comentário ──► PENDING ──worker──► SENDING ─┬─► PUBLISHED
                                       ▲                          ├─► RETRYING ──(1,2,5,10,30 min)──┘
                                       └── verify: não saiu ──────┤
                                                                  └─► FAILED (recusa, sem permissão, esgotou, incerto)
```

## Dados

Mudanças de schema, registradas em `data-model.md` (seção "Tabelas da spec 03") e criadas na migration `<timestamp>_composer`:

| Tabela | Mudança | Para quê |
| --- | --- | --- |
| `posts` | + `first_comment text null` (CHECK ≤ 8.000) | Comentário-base (CMP-11.1) |
| `posts` | + `planned_at timestamptz null` | Dia e hora pretendidos de um rascunho, que ainda não tem `run_at` (CMP-02.1, 08.1, 08.2) |
| `posts` | + `search_text text not null default ''` e índice GIN `gin_trgm_ops` (extensão `pg_trgm`) | Busca sem maiúsculas nem acentos (CMP-03.2) |
| `posts` | + índice (`location_id`, `planned_at`) parcial `scheduled_at IS NULL AND deleted_at IS NULL` | Rascunhos no calendário (CMP-01, NF1) |
| `post_targets` | + `first_comment_override text null` (CHECK ≤ 8.000); + único (`id`, `location_id`) | Comentário por rede (CMP-11.1); alvo da FK composta (ADR-018) |
| `post_comments` (nova, classe Tenant) | ver abaixo | Ciclo do primeiro comentário (CMP-11.3–11.7) |

**`post_comments`** — PK `target_id`; FK composta (`target_id`, `location_id`) → `post_targets` (`id`, `location_id`), `ON DELETE CASCADE`.

| Coluna | Tipo | Regra |
| --- | --- | --- |
| target_id | uuid PK | Um comentário por destino |
| location_id | uuid FK → locations | |
| platform | `social_platform` | Copiada do destino (`INSTAGRAM` ou `FACEBOOK`, CHECK) |
| status | `post_comment_status` (`PENDING`, `SENDING`, `RETRYING`, `PUBLISHED`, `FAILED`) | |
| attempt | int | Padrão 0; +1 a cada reserva; chave `comment-<targetId>-<attempt>` |
| auto_retries | int | 0 a 5 (CHECK) |
| next_attempt_at | timestamptz nulo | Em `PENDING` (agora) e `RETRYING` |
| lease_until | timestamptz nulo | Em `SENDING` |
| send_started_at | timestamptz nulo | Ponto sem volta do envio |
| external_id, permalink | text nulo | Id e link do comentário na rede (CMP-11.6) |
| failure_message | text nulo | pt-BR, do shared (CMP-11.4) |
| created_at, updated_at | timestamptz | Índices parciais: `next_attempt_at` onde `status IN ('PENDING','RETRYING')`; `lease_until` onde `SENDING` |

Pontos de projeto:
- O texto do comentário **não é copiado** para `post_comments`: ele vem de `first_comment_override ?? posts.first_comment` na hora do envio. Isso é estável porque o motor já bloqueia mudar a base e o ajuste de um destino publicado (Regra 1.6 da spec 02, `POST_LOCKED`), e esta spec estende o bloqueio ao comentário (Regra 1).
- `search_text` é gravado pelo service a cada criação e edição: `normalizeSearch(caption + '\n' + overrides)` (minúsculas, sem acentos por NFD e remoção das marcas). A busca normaliza o termo do mesmo jeito. `unaccent` não entra porque não é imutável e não serve a índice.
- `planned_at` é escrito pelo composer (rascunho com dia escolhido) e, ao agendar, recebe o mesmo `at`. O calendário posiciona o post por `coalesce(scheduled_at, planned_at)`.
- `crm_system` lê só `post_comments` (`target_id`, `location_id`, `platform`, `status`, `next_attempt_at`, `lease_until`), para o dispatcher. Escrita só pelo cliente do app.
- Sem gatilho novo: o comentário não entra no agregado do post.

## Permissões

Sem permissão nova. Leituras novas (calendário, ids, conflitos) pedem `POSTS_VIEW`; ações em massa pedem `POSTS_PUBLISH` (CMP-10.7); o primeiro comentário segue as permissões do post (`POSTS_EDIT` no rascunho, `POSTS_PUBLISH` nos demais). No front, as ações aparecem pelo `can()` do shared (CMP-06.1, 08.5, 09.7).

## Regras do primeiro comentário (`packages/shared/post-rules.ts`)

Entram na configuração versionada (`POST_RULES_VERSION` ganha a data da conferência). Valores da documentação vigente, reconferidos na tarefa do comentário:

| Rede | Tamanho | Outras regras | Permissão (`COMMENT_SCOPES`) |
| --- | --- | --- | --- |
| Instagram | ≤ 2.200 `codepoints` | ≤ 30 hashtags, ≤ 20 menções (contadas só no comentário) | `instagram_manage_comments` (Login do Facebook e Unified Login, mesmos nomes, ADR-019) |
| Facebook | ≤ 8.000 `codepoints` | — | `pages_manage_engagement` |

TikTok e YouTube não aceitam o campo: o composer avisa "só sai no Instagram e no Facebook" (CMP-11.1), e o servidor ignora o comentário nesses destinos (não é erro, porque a base vale para todos).

## API

Todas sob `/api/v1/locations/:locationId`, com o `LocationGuard` e o `PermissionsGuard` da spec 00. Leituras com o limite `authenticated`; escritas do post com `posts_write`; ações em massa com o limite novo `posts_bulk`.

| Método | Rota | Papel | Corpo / query | Resposta | Requisitos |
| --- | --- | --- | --- | --- | --- |
| GET | `/posts/calendar` | `POSTS_VIEW` | `CalendarQuery` | `CalendarResponse` | CMP-01.1–01.3, 02.1–02.5, 03.1, 03.2, NF1 |
| GET | `/posts` (muda) | `POSTS_VIEW` | `ListPostsQuery` + `q`, `accountIds` | `Paginated<PostSummary>` | CMP-01.5, 03.1, 03.2 |
| GET | `/posts/ids` | `POSTS_VIEW` | `ListPostsQuery` sem paginação | `{ ids: string[]; total: number }` (até 501 ids) | CMP-10.1, 10.5 |
| GET | `/posts/conflicts` | `POSTS_VIEW` | `ConflictsQuery` | `PostConflict[]` | CMP-02.5 |
| POST | `/posts/bulk` | `POSTS_PUBLISH` | `BulkBody` | `BulkResult` | CMP-10.2–10.7 |
| POST/PATCH | `/posts`, `/posts/:postId` (mudam) | como na spec 02 | + `plannedAt`, `firstComment`, `targets[].firstCommentOverride` | `PostDetail` | CMP-04.3, 08.1, 08.2, 11.1, 11.2, 11.5 |
| GET | `/posts/:postId` (muda) | `POSTS_VIEW` | — | `PostDetail` + comentário por destino | CMP-07.1, 11.4, 11.6 |
| GET | `/social-accounts` (muda, spec 01) | `SOCIAL_ACCOUNTS_VIEW` | — | `SocialAccountDto` + `canComment` | CMP-04.2, 11.5 |

As demais rotas da spec 02 (`schedule`, `cancel`, `DELETE`, `retry`, `resolve`) são usadas como estão: arrastar e "Mover para…" chamam `schedule` (CMP-09); as ações por destino chamam `retry` e `resolve` (CMP-07.3, 07.5).

## Schemas (packages/shared)

```ts
// packages/shared/src/schemas/posts.ts (acréscimos)
const SearchTerm = z.string().trim().min(3).max(100);          // CMP-03.2
const AccountIds = csvList(UuidSchema).pipe(z.array(UuidSchema).max(25));
export const POST_CONFLICT_WINDOW_MIN = 60;                    // CMP-02.5
export const BULK_MAX_POSTS = 500;                             // CMP-10.5
export const FirstComment = z.string().max(8_000);

// ListPostsQuery: + q: SearchTerm.optional(), accountIds: AccountIds.optional() (substitui accountId)

export const CalendarQuery = z.strictObject({
  from: z.iso.date(), to: z.iso.date(),                        // fuso da sub-conta, inclusivas; ≤ 42 dias
  status: statusList.optional(), accountIds: AccountIds.optional(),
  platform: SocialPlatformEnum.optional(), q: SearchTerm.optional(),
}).refine(…from ≤ to e intervalo ≤ 42 dias…);

export interface CalendarItem {
  id: string; status: PostStatus;
  at: string;                         // coalesce(scheduledAt, plannedAt)
  isPlanned: boolean;                 // true = rascunho no dia pretendido (sem horário agendado)
  captionPreview: string;             // 140 caracteres
  thumbnail: { url: string; kind: 'IMAGE' | 'VIDEO' } | null; mediaCount: number;
  targets: Array<Pick<PostTargetView, 'id' | 'accountId' | 'platform' | 'status' | 'holdReason' | 'failureReason'>>;
  conflict: boolean;                  // algum destino a < 60 min de outro da mesma conta
  reschedulable: boolean;             // algum destino em SCHEDULED/ON_HOLD e nenhum em QUEUED/PUBLISHING/RETRYING
}
export interface CalendarResponse {
  timezone: string;
  items: CalendarItem[];              // até 2.000, em ordem de `at`
  truncated: boolean;
  days: Array<{ date: string; count: number }>;   // contagem por dia local, mesmos filtros (CMP-02.4)
}

export const ConflictsQuery = z.strictObject({
  at: z.iso.datetime({ offset: true }), accountIds: AccountIds, excludePostId: UuidSchema.optional(),
});
export interface PostConflict { postId: string; accountId: string; at: string; captionPreview: string }

export const BulkBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('SHIFT'), postIds: z.array(UuidSchema).min(1).max(5_000),
    amount: z.number().int().min(-365).max(365).refine((n) => n !== 0),
    unit: z.enum(['DAYS', 'HOURS', 'MINUTES']) }),
  z.strictObject({ action: z.literal('CANCEL'), postIds: z.array(UuidSchema).min(1).max(5_000) }),
  z.strictObject({ action: z.literal('DELETE'), postIds: z.array(UuidSchema).min(1).max(5_000) }),
]);   // o teto de 500 é do service, com BULK_TOO_LARGE (CMP-10.5); o zod só barra abuso
export interface BulkResult {
  total: number; succeeded: number;
  failed: Array<{ postId: string; captionPreview: string; code: BulkFailureCode; message: string }>;
}
export type BulkFailureCode = 'POST_LOCKED' | 'POST_NOT_FOUND' | 'POST_NOT_SCHEDULED' | 'POST_NOT_DELETABLE'
  | 'SCHEDULE_IN_PAST' | 'SCHEDULE_TOO_FAR' | 'ACCOUNT_NOT_ACTIVE' | 'POST_VALIDATION_FAILED';

// CreatePostBody / UpdatePostBody: + plannedAt: z.iso.datetime({ offset: true }).nullable().optional(),
//   + firstComment: FirstComment.optional(); TargetInput: + firstCommentOverride: FirstComment.nullable().default(null)

export type PostCommentStatus = 'PENDING' | 'SENDING' | 'RETRYING' | 'PUBLISHED' | 'FAILED';
// PostTargetView: + firstCommentOverride: string | null;
//   + comment: { status: PostCommentStatus; permalink: string | null; failureMessage: string | null } | null
// PostDetail: + plannedAt: string | null; firstComment: string | null
// PostSummary: + plannedAt, thumbnail, mediaCount (a Lista mostra "+N", CMP-01.5)
// PostIssueCode: + 'COMMENT_TOO_LONG' | 'COMMENT_PERMISSION_MISSING' (field = 'firstComment')
```

Também no shared:
- `date.ts`: `zonedParts(instant, tz)`, `fromZonedParts({ year, month, day, hour, minute }, tz)` (horário inexistente na virada do horário de verão → primeiro minuto válido depois; horário repetido → o primeiro), `shiftInstant(instant, amount, unit, tz)` (em `DAYS`, soma no calendário local e mantém a hora local; em `HOURS` e `MINUTES`, soma tempo absoluto), `localDate(instant, tz)`, `weekStart(date)` (domingo), `monthGrid(year, month)` (6 semanas).
- `normalizeSearch(text)` (CMP-03.2), `validateComment(platform, text) → PostIssue[]` (CMP-11.2), `COMMENT_SCOPES` (CMP-11.5), `POST_COMMENT_MESSAGES` (pt-BR) e `RATE_LIMITS.posts_bulk = { limit: 10, ttlMs: 60_000, key: 'user+location' }`.

## Regras e algoritmos

**1. Criar e editar com comentário e dia pretendido** (CMP-04.3, 08.1, 08.2, 11.1, 11.2, 11.5): estende a Regra 1 da spec 02.
1. `plannedAt` é aceito em qualquer estado e não passa pela validação de horário (rascunho pode ficar no passado). Ao agendar, a Regra 2 grava `planned_at = at`.
2. O bloqueio da spec 02 (Regra 1.6) passa a valer também para `firstComment` (como a legenda-base) e `firstCommentOverride` (como o ajuste do destino): mudar exige os destinos nos estados editáveis, senão 409 `POST_LOCKED`.
3. `search_text` é recalculado na mesma transação sempre que a legenda ou um ajuste muda.
4. Validação (Regra 3 da spec 02, só nos destinos `SCHEDULED`/`ON_HOLD`/`FAILED` editados e ao agendar): para Instagram e Facebook com comentário efetivo não vazio (`firstCommentOverride ?? firstComment`), soma `validateComment` e confere `COMMENT_SCOPES[authProvider][platform] ⊆ social_grants.scopes` da conta. Faltou → issue `COMMENT_PERMISSION_MISSING` naquele destino, dentro do 422 `POST_VALIDATION_FAILED` (CMP-11.5, decisão do dono). Rascunho continua sem validação (AGE-01.4).

**2. Consulta do calendário** (CMP-01.1–01.3, 02.1–02.5, 03.1, 03.2, NF1), `CalendarService.query`, numa `tenantTransaction` só de leitura:
1. Intervalo: `[startOfDayInTimeZone(from, tz), startOfDayInTimeZone(to, tz, 1))`, com `tz = location.timezone`. Mais de 42 dias → 400 `VALIDATION_ERROR`.
2. Posts não apagados com `scheduled_at` no intervalo **ou** (`scheduled_at IS NULL` e `planned_at` no intervalo), mais os filtros: `status`, `accountIds`/`platform` (existe destino que casa), `q` (`search_text LIKE '%' || termo || '%'`, com `%`, `_` e `\` do termo escapados). Status padrão do front: todos menos `CANCELED`.
3. Ordem por `at`, `id`; até 2.000 itens (`truncated = true` se houver mais; o front pede para filtrar). Busca em duas consultas: posts com o primeiro asset e a contagem de mídias, e os destinos desses posts.
4. `days`: `count(*)` agrupado pelo dia local de `at` (`date_trunc('day', at AT TIME ZONE $tz)`, com `Prisma.sql` parametrizado, ADR-004), com os mesmos filtros e sem o teto.
5. Conflitos: destinos não `CANCELED`/`DRAFT`/`FAILED` com `run_at` em `[início − 60 min, fim + 60 min)`, **sem os filtros** (um post escondido pelo filtro ainda conflita), ordenados por conta e horário; dois vizinhos da mesma conta a menos de `POST_CONFLICT_WINDOW_MIN` marcam os dois posts com `conflict = true` (CMP-02.5).
6. `reschedulable` sai do estado dos destinos (Regra 2.1 da spec 02).

`GET /posts/conflicts` (composer, CMP-02.5): mesma regra do passo 5 para as contas e o horário escolhidos, sem o próprio post.

**3. Ações em massa** (CMP-10.2–10.7), `BulkService.apply`:
1. Ids repetidos são removidos. Mais de 500 → 422 `BULK_TOO_LARGE`, nada muda.
2. Cada post é tratado **na sua própria transação**, em sequência, chamando o mesmo service da ação individual (o post de outra sub-conta não aparece por causa do RLS e entra como `POST_NOT_FOUND`). Um erro de domínio vira uma linha em `failed` com o código e a mensagem pt-BR; um erro inesperado interrompe e responde 500, com os já aplicados mantidos (cada um já gravou sua auditoria).
3. `SHIFT`: destinos afetados como na Regra 2.1 da spec 02 (`DRAFT`, `SCHEDULED`, `ON_HOLD`). Sem nenhum com `run_at` → `POST_NOT_SCHEDULED`. Horário-base = menor `run_at` dos afetados; novo = `shiftInstant(base, amount, unit, tz)`, truncado ao minuto; segue a Regra 2 da spec 02 com esse `at` (passado, longe demais, conta não `ACTIVE`, validação e `POST_LOCKED` viram linhas em `failed`).
4. `CANCEL` e `DELETE`: Regra 4 da spec 02.
5. Auditoria: cada post grava o que a ação individual grava (`post.rescheduled`, `post.canceled`, `post.deleted`) com `data.bulkId`; ao fim, uma linha `post.bulk_action` com `bulkId`, ação, deslocamento, `total`, `succeeded` e quantos falharam por código (CMP-10.6).
6. Tempo: 500 posts em até 15 s (medido na integração); o front mostra progresso indeterminado e bloqueia a barra até a resposta.

**4. Primeiro comentário** (CMP-11.3, 11.4, 11.6, 11.7, NF6):
1. **Criação**: quando a publicação marca um destino Instagram ou Facebook `PUBLISHED` (Regra 7.5 e 7b da spec 02) e o comentário efetivo não está vazio, a **mesma transação** insere `post_comments (status = 'PENDING', next_attempt_at = now())`. Depois do commit, `CommentService.kick(targetId)` enfileira o envio sem esperar o dispatcher.
2. **Reserva**: job `comment { locationId, agencyId, targetId, attempt }` na fila da rede (`publish-instagram` / `publish-facebook`, que já tem o limite por conta), `jobId = comment-<targetId>-<attempt>`:
   ```sql
   UPDATE post_comments SET status = 'SENDING', attempt = attempt + 1, lease_until = now() + interval '2 minutes',
          send_started_at = null
   WHERE target_id = $id AND status IN ('PENDING', 'RETRYING') AND attempt = $attempt - 1
     AND next_attempt_at <= now() + interval '60 seconds'
   RETURNING attempt
   ```
   Nenhuma linha → job antigo ou repetido; termina sem fazer nada.
3. **Envio**: `getCredentials`; grava `send_started_at = now()` antes do `POST`; `publisher.publishComment({ externalPostId, text })`: Instagram `POST /{ig-media-id}/comments` (`message`); Facebook `POST /{post-id}/comments` (`message`, com o token da Página) e `permalink_url` do comentário. Sucesso → `PUBLISHED`, `external_id`, `permalink` (Instagram não devolve link: fica nulo, CMP-11.6).
4. **Erros**:
   - temporário **antes** do envio → `RETRYING` com `[1, 2, 5, 10, 30]` min, como o AGE-08.1; depois da 5ª → `FAILED`, "A rede ficou indisponível e o comentário não saiu";
   - temporário ou queda **depois** do envio → verificação (passo 5);
   - recusa do conteúdo → `FAILED` com a mensagem do mapa de erro, sem novas tentativas;
   - falta de permissão (Meta `#10`/`#200` em comentário) → `FAILED`, "A conta não tem permissão para comentar. Reconecte a conta para publicar comentários";
   - token inválido (`#190`) → `HealthService.markGrantNeedsReauth` (spec 01) e `FAILED`, "A conta precisa ser reconectada". O destino continua `PUBLISHED` em todos os casos (CMP-11.4).
5. **Verificação** (job `verify-comment`, `jobId = verify-comment-<targetId>-<attempt>-<lease em ms>`), quando `lease_until` vence em `SENDING` com `send_started_at` preenchido: lista os comentários do post (Instagram `GET /{media}/comments?fields=id,text,username,timestamp`; Facebook `GET /{post}/comments?filter=stream&fields=id,message,from,created_time,permalink_url`), procura o da própria conta com o texto exato e horário ≥ `send_started_at − 1 min`. Achou → `PUBLISHED`; não achou → passo 4 (é seguro repetir, porque o comentário seria listado); a rede não respondeu → `lease_until = now + 1 min` e nova verificação, até 30 min; depois, `FAILED` com "Não confirmamos se o comentário saiu; confira na rede". `send_started_at` nulo → nada foi enviado: passo 4 como temporário antes do envio.
6. **Dispatcher** (mesmo ciclo de 5 s da spec 02): lê com o cliente de sistema os `post_comments` `PENDING`/`RETRYING` com `next_attempt_at ≤ now + 60 s` e os `SENDING` com `lease_until < now`, e enfileira `comment` (com o `attempt` esperado) ou `verify-comment` no contexto da sub-conta. Isso recupera jobs perdidos com o Redis reiniciado.
7. **Auditoria** (sistema): `post_comment.published` e `post_comment.failed` com `targetId`, `platform` e o motivo, **sem o texto** (CMP-11.7).
8. **Segredos e logs**: jobs só com ids e `locationId`; o texto não vai para log, auditoria nem payload (CMP-NF6). O teste de caos da spec 02 ganha comentários: cada um publicado no máximo uma vez.

**5. Escopos para comentar** (CMP-11.5): `COMMENT_SCOPES` fica fora de `REQUIRED_SCOPES`. Assim, conectar sem a permissão de comentar continua possível (CON-01.6 só exige publicação e métricas), e a verificação diária não derruba contas antigas por falta dela. Mudanças na spec 01:
- a configuração `META_FACEBOOK_CONFIG_ID` passa a listar `pages_manage_engagement` e `instagram_manage_comments`, e a `META_INSTAGRAM_CONFIG_ID`, `instagram_manage_comments` (painel da Meta e `revisoes-plataformas.md`);
- a verificação diária (`HealthService`) passa a gravar em `social_grants.scopes` os escopos lidos, para a permissão removida na rede aparecer no composer;
- `SocialAccountDto` ganha `canComment` (conta Instagram ou Facebook cujo grant tem os `COMMENT_SCOPES`).

**6. Arrastar e mover** (CMP-09):
1. Só MANAGER (`can('POSTS_PUBLISH')`) e só itens com `reschedulable = true` são arrastáveis; os demais não recebem o `useDraggable` (CMP-09.7).
2. Ao soltar no Mês: `at = fromZonedParts({ dia de destino, hora e minuto locais de origem }, tz)` (CMP-09.1). Na grade: dia e horário do alvo, em passos de 15 min (CMP-09.2).
3. Antes da chamada, o front confere `at < agora` e recusa sem ir ao servidor (CMP-09.4). Chama `schedule({ at })`, com atualização otimista do item no cache do calendário e rollback no erro, com a mensagem do código (`POST_LOCKED`, `SCHEDULE_IN_PAST`, `ACCOUNT_NOT_ACTIVE`, `POST_VALIDATION_FAILED`) (CMP-09.3, 09.4).
4. Sucesso → toast "Post movido para dd/mm às HH:mm" com "Desfazer" por 8 s, que chama `schedule({ at: anterior })`. Se o anterior já passou, o Desfazer some (CMP-09.5).
5. "Mover para…" no menu do card abre o diálogo com a mesma grade do mês pequena e o campo de hora; usa os passos 3 e 4 (CMP-09.6).

**7. Atualização do status** (CMP-07.7): sem WebSocket até a spec 08. O post aberto é consultado de novo a cada 15 s enquanto a aba estiver visível (`refetchInterval` do TanStack Query, `refetchIntervalInBackground: false`, e consulta ao voltar o foco). O calendário consulta a cada 60 s e ao voltar o foco. Com o limite `authenticated` (300/min), sobra folga.

**8. Composer: formato e prévia**:
1. Formato sugerido por destino (`suggestFormat(platform, media)` no shared): Instagram `PHOTO` (1 imagem), `CAROUSEL` (2 ou mais), `REEL` (1 vídeo); Facebook `TEXT` (sem mídia), `LINK` (sem mídia e opção de link), `PHOTO`, `VIDEO`; TikTok e YouTube `VIDEO`. O usuário pode trocar na aba da rede.
2. Contador (CMP-04.5): sem "Personalizar por rede", a legenda-base é medida contra o menor limite das redes escolhidas (cada uma pela sua contagem: `codepoints`, `utf16` ou `utf8bytes`); com ela ligada, cada aba mede contra a sua rede.
3. Ligar "Personalizar por rede" não copia nada: o ajuste vazio significa "usa a base" (`captionOverride = null`). Desligar com ajustes preenchidos pede confirmação e apaga os ajustes.
4. Prévia (CMP-05): componentes simples por rede com a proporção do formato (feed do Instagram entre 4:5 e 1,91:1 pela primeira mídia, Reel e TikTok 9:16, YouTube 16:9 ou 9:16 quando o vídeo é vertical), avatar e nome da conta, navegação do carrossel e corte da legenda com "mais" (Instagram 125 caracteres, Facebook 480, TikTok 100, YouTube mostra o título e 100 caracteres da descrição; aproximações em `previews/truncation.ts`). Vídeo usa `<video preload="metadata" muted>` com a URL pública do asset.

## Jobs e eventos

| Fila | Job | Quem enfileira | Tenant | Retry | Requisitos |
| --- | --- | --- | --- | --- | --- |
| `publish-instagram`, `publish-facebook` | `comment` `{ targetId, attempt }` | `CommentService.kick` após o `PUBLISHED`, dispatcher | sub-conta | nenhum no BullMQ (novas tentativas no banco, Regra 4.4) | CMP-11.3, 11.4 |
| idem | `verify-comment` `{ targetId, attempt }` | dispatcher | sub-conta | nenhum no BullMQ (o dispatcher manda outro quando o prazo vencer) | CMP-11.4, NF6 |

Ids sem `:`; payloads com `locationId` e `agencyId`; jobs concluídos ficam 24 h para a deduplicação por `jobId`, como na spec 02.

## Erros

| Código | HTTP | Quando |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | zod falhou; intervalo do calendário > 42 dias; termo de busca com menos de 3 caracteres |
| `FORBIDDEN` | 403 | EDITOR/VIEWER em ação em massa (CMP-10.7) ou agendando pelo composer (CMP-06.1) |
| `POST_NOT_FOUND` | 404 | (por post, dentro de `BulkResult.failed`) post de outra sub-conta ou apagado |
| `POST_NOT_SCHEDULED` | 409 | (por post, em `failed`) "Adiar" num post sem horário (só rascunho) (CMP-10.4) |
| `BULK_TOO_LARGE` | 422 | mais de 500 posts numa ação em massa (CMP-10.5) |
| `POST_VALIDATION_FAILED` | 422 | como na spec 02; agora também com as issues `COMMENT_TOO_LONG` e `COMMENT_PERMISSION_MISSING` (CMP-11.2, 11.5) |
| `RATE_LIMITED` | 429 | limite `posts_bulk`, `posts_write` ou geral (CMP-NF4) |

Os códigos da spec 02 (`POST_LOCKED`, `POST_VERSION_CONFLICT`, `ACCOUNT_NOT_ACTIVE`, `SCHEDULE_IN_PAST`, `SCHEDULE_TOO_FAR`, `POST_NOT_DELETABLE`, `POST_NOT_RETRYABLE`) chegam ao front pelas rotas existentes e dentro de `BulkResult.failed`, com o texto pt-BR do `post-errors.ts`. Status do comentário (não são respostas HTTP): `PENDING`, `SENDING`, `RETRYING`, `PUBLISHED`, `FAILED`, com as mensagens de `POST_COMMENT_MESSAGES`.

## Front

**Rotas** (dentro de `/l/:locationId`, com o guard de sub-conta da spec 00; item "Calendário" no topo da navegação da sub-conta):

| Rota | Tela | Requisitos |
| --- | --- | --- |
| `calendario` | Calendário (Mês, Semana, Dia, Lista) | CMP-01, 02, 03, 08, 09, 10 |
| `posts/novo?data=AAAA-MM-DD&hora=HH:mm&conta=<id>` | Composer de post novo, com dia, hora e conta pré-escolhidos | CMP-04, 06, 08, 11 |
| `posts/:postId` | Composer do post existente com o painel dos destinos (link do e-mail de falha) | CMP-04.1, 07 |

**Estado na URL** (CMP-03.3, 03.4): `calendario?visao=mes|semana|dia|lista&data=AAAA-MM-DD&status=SCHEDULED,FAILED&contas=<id>,<id>&rede=INSTAGRAM&q=texto&pagina=2`. `calendar-url.ts` lê com um schema zod em que cada campo tem `.catch(padrão)`: valor inválido cai no padrão sem erro. Sem `visao` na URL, vale a última visão do `localStorage` (`crm:calendar-view:<userId>`), e depois "Mês" (CMP-01.4). "Limpar filtros" mantém visão e data (CMP-03.5). A busca espera 300 ms (`useDebouncedValue`) e só vai à URL com 3 caracteres ou mais (CMP-03.2).

**Calendário**:
- Barra: "‹ ›", "Hoje", título do período, seletor de visão, filtros (status, contas com avatares, rede), busca, "Limpar filtros" e o fuso sempre visível ("Horários em America/Sao_Paulo (GMT-03:00)") (CMP-01.1, 01.3, 03).
- Mês: 6 semanas começando no domingo; cada dia com a contagem (`days`), até 3 cards e "+N" que abre um popover com o dia inteiro (CMP-02.3, 02.4). Semana e Dia: grade de 00h a 23h com linhas de 15 min, cards posicionados pelo horário, contagem no cabeçalho de cada dia na Semana, linha do "agora" (CMP-01.2). Lista: tabela paginada (`GET /posts`) com legenda, miniatura com "+N", status, horário e contas (CMP-01.5).
- Card: hora (24 h), trecho da legenda, miniatura (vídeo com ícone), ícone de cada conta com bolinha de status, e uma faixa de texto quando há problema ("1 falhou", "Retido: reconectar", "Conflito de horário") (CMP-02.1, 02.2, 02.5). Rascunho com `isPlanned` aparece tracejado e com "Rascunho". Passar o cursor ou focar abre a prévia (HoverCard do radix, já no ADR-014) (CMP-02.6).
- Clique em espaço vazio (EDITOR e MANAGER, CMP-08.5): na grade, abre `posts/novo` com dia e hora do horário clicado; no Mês, com o dia e 09:00 (hoje depois das 09:00: a próxima hora cheia). Horário ou dia no passado não reage (cursor padrão, sem botão) (CMP-08.1–08.3). Com filtro de exatamente uma conta, vai `conta=<id>` (CMP-08.4).
- Teclado (CMP-NF2): a grade é uma `grid` ARIA com tabindex móvel; setas mudam de dia ou horário, Enter abre o card ou cria no espaço vazio, Esc fecha a prévia. O `@dnd-kit` usa o sensor de teclado (espaço pega e solta, setas movem) com anúncios em pt-BR, e "Mover para…" fica no menu de ações (CMP-09.6).
- Ações em massa (só Lista, só MANAGER): caixa por linha, "Selecionar página" e "Selecionar todos os N" (`GET /posts/ids`; com `total > 500`, o botão fica desabilitado e explica o limite). Barra: "Adiar" (diálogo com quantidade, unidade e direção), "Cancelar", "Apagar", com confirmação mostrando a quantidade. O resultado abre um diálogo "X de Y atualizados" com a tabela dos que falharam e o motivo (CMP-10.1–10.5).

**Composer** (duas colunas a partir de 1280 px; abaixo disso, a prévia vai para uma aba):
- Contas (`account-picker`): combobox (`cmdk`) com busca, "Selecionar todas", "Limpar", avatar, rede e status; `NEEDS_REAUTH` com aviso e link "Reconectar" (fluxo da spec 01); `DISCONNECTED` só se já for destino (CMP-04.2).
- Legenda-base com contador; "Personalizar por rede" abre as abas por rede com legenda, comentário e opções (formato; TikTok privacidade, comentários, dueto, costura, conteúdo comercial; YouTube título, privacidade, para crianças, tags; Facebook link) (CMP-04.3, 04.5).
- Primeiro comentário com contador e o aviso "Só sai no Instagram e no Facebook"; contas sem `canComment` mostram "Esta conta não tem permissão para comentar. Reconectar" (CMP-11.1, 11.5).
- Mídia: grade de miniaturas arrastável (o mesmo `@dnd-kit`, com teclado) para reordenar, "Da biblioteca" (diálogo com a lista de assets da spec 00) e "Enviar arquivo" (`lib/upload.ts`) (CMP-04.4).
- Problemas (CMP-04.6, 04.7): `validateTarget` e `validateComment` a cada mudança (com `useDeferredValue`), listados por destino no topo e no campo; o 422 do servidor é mapeado do mesmo jeito (`details.targets[].issues[].field`).
- Conflito (CMP-02.5): ao escolher horário e contas, `GET /posts/conflicts`; aviso não bloqueante com os posts próximos.
- Rodapé: "Salvar rascunho" (EDITOR e MANAGER), "Agendar" e "Publicar agora" (só MANAGER); VIEWER vê tudo desabilitado com "Você tem acesso só de leitura" (CMP-06.1). Post existente agendado: "Salvar alterações" (`PATCH`) e "Reagendar" (`schedule`).
- Modal de agendar: grade do mês pequena, campo de hora `HH:mm` (24 h) com lista sugerindo de 5 em 5 minutos e digitação livre, fuso visível, datas fora de `[agora, agora + 365 dias]` desabilitadas e a mesma checagem ao confirmar (CMP-06.2, 06.3). Um horário para todos os destinos (CMP-06.7).
- "Publicar agora": diálogo listando as contas (CMP-06.4). `ACCOUNT_NOT_ACTIVE`: alerta com as contas e "Reconectar" (CMP-06.5). Sucesso: toast e volta ao calendário em `data=<dia do post>` (CMP-06.6).
- Saída com alterações: `useBlocker` do React Router e `beforeunload` (CMP-04.8). `POST_VERSION_CONFLICT`: diálogo "Outra pessoa salvou este post" com "Copiar meu texto" e "Recarregar"; nada é descartado sem a escolha (CMP-04.9).

**Painel dos destinos** (`targets-panel`, no post existente): conta, formato, status (rótulo e cor + texto), horário, tentativas, motivo em pt-BR, link "Ver na rede" (CMP-07.1); destino travado em leitura com "Já saiu para publicação" ou "Publicado" (CMP-07.2); ações por destino conforme o estado: "Tentar de novo" (`FAILED`), "Reconectar conta" (`ON_HOLD` por conta), "Publicar agora / Reagendar / Cancelar" (`OVERDUE`) (CMP-07.3–07.5); "Cancelar post" e "Apagar" com confirmação (CMP-07.6); linha do comentário com status, link e motivo da falha (CMP-11.4, 11.6).

**Cache** (TanStack Query): `['posts', locationId, 'calendar', query]`, `['posts', locationId, 'list', filtros]`, `['post', locationId, postId]`. Toda escrita invalida `['posts', locationId]` e o detalhe; arrastar faz atualização otimista só na consulta do calendário visível.

**Estados**: carregando com esqueleto da grade; vazio ("Nenhum post neste período" + "Criar post" para quem pode); erro com "Tentar de novo"; `truncated` com "Há mais de 2.000 posts neste período. Use os filtros".

**Telas pequenas** (CMP-NF3): calendário e composer pensados para ≥ 1280 px; Lista e o post (painel dos destinos e leitura) usáveis a 375 px, com a Lista virando cartões.

## Testes

| Nível | O que cobre | Requisitos |
| --- | --- | --- |
| Unit (shared) | `zonedParts`/`fromZonedParts`/`shiftInstant` com fuso de horário de verão (`America/New_York` e `America/Sao_Paulo`), horário inexistente e repetido, virada de mês e ano, semana no domingo, `monthGrid`; `normalizeSearch`; `validateComment` (tamanho por rede, hashtags, menções); `suggestFormat`; schemas novos (strict, 42 dias, `amount ≠ 0`, `q` ≥ 3, `accountIds` ≤ 25) | CMP-01.2, 01.3, 01.6, 03.2, 09.1, 10.2, 11.2 |
| Unit (server) | mapa de erro do comentário (Instagram e Facebook: temporário, recusa, permissão, token); sequência 1, 2, 5, 10, 30 min; busca do comentário na verificação (texto exato, conta própria, horário) | CMP-11.4 |
| Contrato dos publishers | `publishComment` e `verifyComment` contra respostas gravadas (`test/fixtures/social/<rede>/comment-*`) | CMP-11.3, 11.6 |
| Integração (Testcontainers, publisher falso) | calendário: intervalo no fuso, rascunho por `planned_at`, filtros, busca sem acento e com `%`/`_` no termo, `days` com os filtros, conflito a 59 e a 60 min e com post fora do filtro, teto de 2.000 com `truncated`, 42 dias; lista com `q` e `accountIds`; `ids` com `total`; ações em massa: adiar em dias mantendo a hora local na mudança de horário de verão, em horas, para trás, mistura de sucessos e falhas por código, 501 → `BULK_TOO_LARGE`, auditoria por post e da ação, EDITOR → `FORBIDDEN`, 500 posts em ≤ 15 s; comentário: criado na transação do `PUBLISHED`, enviado uma vez, nova tentativa, `FAILED` mantendo o destino `PUBLISHED`, verificação depois de queda (achou/não achou), permissão faltando → `COMMENT_PERMISSION_MISSING` ao agendar, bloqueio de edição do comentário depois de publicado, auditoria sem texto; verificação diária grava os escopos | CMP-01.*, 02.4, 02.5, 03.1, 03.2, 08.2, 10.*, 11.*, NF1 |
| **Isolamento** | `calendar`, `ids`, `conflicts` e `bulk` na suíte: A não vê nem altera posts de B (bulk com id de B → `POST_NOT_FOUND` na linha, nada muda em B); conflitos não consideram posts de B | CMP-NF4, 10.4 |
| **RLS** | `rls-coverage` com `post_comments`; FK composta recusa comentário de destino de outra sub-conta; `crm_system` sem acesso a colunas de conteúdo | CMP-NF4, NF6 |
| **Rate limit** | `posts_bulk` estoura no valor certo | CMP-NF4 |
| Segurança | texto do comentário fora de logs, auditoria e payloads de job | CMP-NF6, 11.7 |
| **Caos** (o da spec 02, ampliado) | 1.000 destinos, metade com comentário; mesmas quedas; ao final, cada comentário publicado no máximo uma vez | CMP-NF6 |
| Componente (web, Testing Library + `vitest-axe`) | URL ⇄ estado (filtro inválido ignorado, última visão); Mês com "+N" e contagem; grade posicionando pelo horário no fuso da sub-conta (diferente do navegador); card com status por destino e texto de problema; prévia no hover e no foco; clique no vazio (passado não reage, VIEWER sem opção, conta do filtro); arrastar com o sensor de teclado (MANAGER só), rollback e Desfazer; "Mover para…"; seleção e diálogo de resultado da massa; composer: contas (status, reconectar, desconectada só se destino), abas por rede, contador pelo menor limite, problemas ao vivo e do 422, comentário e aviso de permissão, modal de agendar (24 h, passos de 5, limites), publicar agora com confirmação, `ACCOUNT_NOT_ACTIVE`, saída com alterações, conflito de versão; painel dos destinos com cada ação; consulta a cada 15 s; `axe` sem violações e navegação por teclado; Lista e post a 375 px | CMP-01.*, 02.*, 03.*, 04.*, 05.*, 06.*, 07.*, 08.*, 09.*, 10.1, 10.4, 11.1, 11.4–11.6, NF2, NF3 |
| **E2E** (Playwright: api, worker e scheduler com publisher falso, web pelo `vite preview`) | MANAGER cria posts pelo clique no vazio, agenda um mês (30 posts em 4 redes), arrasta um, adia 5 em massa, publica agora um, e todos saem; EDITOR cria rascunho e não vê "Agendar"; Mês com 500 posts abre em ≤ 1,5 s (p95 de 10 aberturas) | CMP-NF1, NF5, 06.1, 08.1, 09.1, 10.2 |
| Manual documentado (sandbox, `docs/testes/composer-sandbox.md`) | primeiro comentário no Instagram (dois caminhos) e na Página de teste; remover a permissão de comentar e ver o bloqueio ao agendar | CMP-11.3, 11.5, 11.6, NF5 |

Cada teste cita o ID: `it('[CMP-10.4] adiar em massa aplica nos demais quando um post está travado')`.

## Decisões e alternativas

- **Calendário próprio + `@dnd-kit/core`** (ADR-022): o fuso da sub-conta, o teclado e o visual do shadcn pesaram contra FullCalendar e react-big-calendar. Sem biblioteca de datas: `Intl` no shared.
- **Comentário numa tabela à parte, sem mexer no status do destino**: o requisito diz que a falha do comentário não derruba o post (CMP-11.4); misturar os dois ciclos no `post_targets` complicaria o gatilho do agregado e a idempotência do envio principal.
- **Verificação antes de repetir o comentário**, como no post: Instagram e Facebook listam os comentários do post, então dá para provar que não saiu e repetir com segurança.
- **Permissão de comentar fora de `REQUIRED_SCOPES`**: colocá-la lá faria a verificação diária marcar `PERMISSION_REMOVED` em toda conta sem ela, e bloquearia conectar quem não quer comentários. O bloqueio fica só onde o requisito pede: ao agendar um destino com comentário (CMP-11.5).
- **Ações em massa síncronas, um post por transação**: 500 posts cabem em poucos segundos e o usuário quer o resultado na hora; uma fila com progresso seria mais código para pouco ganho. Uma transação só para tudo violaria o CMP-10.4 (aplicar nos demais).
- **`planned_at` no post**: sem ele, o rascunho criado pelo clique no calendário (o EDITOR não agenda) perderia o dia escolhido e sumiria do calendário.
- **Busca por coluna normalizada + `pg_trgm`** em vez de `unaccent`: `unaccent` não é imutável (não serve a índice) e a normalização em TS é a mesma no termo e no texto.
- **Consulta periódica em vez de WebSocket** (CMP-07.7): o WebSocket é da spec 08; 15 s atende os 30 s do requisito.
- **Conflitos calculados no servidor sem os filtros**: um post escondido pelo filtro continua conflitando de verdade.

## Mudanças em specs anteriores

- **Spec 02**: `ListPostsQuery.accountId` vira `accountIds` (lista) e ganha `q`; `PostSummary`/`PostDetail`/`PostTargetView` ganham `plannedAt`, `thumbnail`, `mediaCount`, `firstComment`, `firstCommentOverride` e `comment`; a publicação cria o `post_comments` na transação do `PUBLISHED`; o dispatcher ganha os passos do comentário; o teste de caos ganha comentários. O único consumidor do contrato hoje é o `posts-api.ts` do web, sem telas.
- **Spec 01**: `HealthService` grava os escopos lidos em `social_grants.scopes`; `SocialAccountDto.canComment`; as configurações da Meta pedem os escopos de comentário (`revisoes-plataformas.md`).

## Changelog

| Data | Mudança |
| --- | --- |
| 14/12/2026 | Versão inicial. Schema: `posts.first_comment`, `planned_at`, `search_text` (com `pg_trgm`), `post_targets.first_comment_override`, único (`id`, `location_id`) em `post_targets`, tabela `post_comments` e enum `post_comment_status` (registrados em `data-model.md`). Rotas novas `calendar`, `ids`, `conflicts`, `bulk`; limite `posts_bulk`; ADR-022. Fecham as perguntas em aberto do requirements: escopos de comentário (`instagram_manage_comments`, `pages_manage_engagement`, fora de `REQUIRED_SCOPES`), calendário próprio com `@dnd-kit/core`, consulta a cada 15 s. Códigos novos além do requirements: `POST_NOT_SCHEDULED`, issue `COMMENT_TOO_LONG`. |
| 14/12/2026 | Aprovado pelo dono, com o ADR-022. |
| 14/12/2026 | Tarefa 4 (detalhes que o design não previa): editar só `plannedAt`, `firstComment` ou `firstCommentOverride` sobe a versão do post, mas leva a preparação para a versão nova (`prepared_version` acompanha) em vez de descartá-la, porque o comentário é lido no envio e o dia pretendido não entra no preparo. O texto do comentário é `effectiveComment` do shared (o do destino ou o base, sem espaços nas pontas; só espaços conta como sem comentário), o mesmo na validação e no envio. `search_text` inclui os ajustes dos destinos cancelados, para a busca não depender do histórico. A miniatura usa `MEDIA_PUBLIC_URL` + `storage_key`, como o avatar das contas. |
| 14/12/2026 | Tarefa 5 (detalhes que o design não previa): `CalendarItem.isPlanned` é verdadeiro só em rascunho sem horário agendado; um post todo cancelado fica sem `scheduled_at` e aparece no `planned_at` que tinha, com `isPlanned = false`. Posts sem `scheduled_at` nem `planned_at` (rascunho sem dia) não aparecem no calendário, só na Lista. `GET /posts/ids` aceita o mesmo `ListPostsQuery` da lista e ignora a paginação. Na busca, `q` é texto livre: a suíte de injeção confere que os payloads viram busca literal em vez de recusa. |
| 14/12/2026 | Tarefa 9: com `from`/`to`, `GET /posts` (e `GET /posts/ids`) filtra pelo horário agendado ou, sem ele, pelo dia pretendido, como o calendário; rascunho sem dia só aparece na Lista sem intervalo. |
| 14/12/2026 | Tarefa 6 (detalhes que o design não previa): no `SHIFT`, post sem destino que agendar alcance (todos publicados ou cancelados) sai como `POST_LOCKED`, como no agendamento individual; `POST_NOT_SCHEDULED` só quando há destino alcançável e nenhum tem horário. `CANCEL` num post sem nada a cancelar conta como sucesso sem auditoria do post, como na rota individual. Em `failed`, `captionPreview` vem vazio quando o post não é visível (outra sub-conta). `BULK_TOO_LARGE` leva `details.max`. A linha `post.bulk_action` grava `data = { bulkId, action, shift?: { amount, unit }, total, succeeded, failed: { <código>: n } }`, com `entityId` nulo; `post.bulk_action` entra em `AUDIT_ACTIONS`. |
| 14/12/2026 | Tarefa 7 (detalhes que o design não previa): o `kick` e o dispatcher mandam o job `comment` pelo mesmo `ensureComment` (`jobId` `comment-<targetId>-<attempt>`; job que falhou antes de reservar volta para a fila), com o atraso até `next_attempt_at`; nova tentativa não enfileira na hora, o dispatcher pega no ciclo. Comentário não passa pelo limite por conta da publicação (só pelo limitador da fila). Prazo do `SENDING` de 2 min, renovado a cada minuto durante o envio. Conta já sem acesso (`AccountNotUsableError`) também vira `FAILED` "precisa ser reconectada"; destino sem `external_id` ou comentário vazio no envio vira `FAILED` `POST_UNAVAILABLE`. Na verificação: recusa da rede ao listar → `FAILED` com a mensagem dela; token inválido → `markGrantNeedsReauth` e `FAILED` "confira na rede" (como o AGE-10.3: sem acesso não há como conferir). Ações novas de auditoria no shared: `post_comment.published` e `post_comment.failed` (`entity = post_comment`, dados `targetId`, `platform`, `attempt` e `reason`). |
