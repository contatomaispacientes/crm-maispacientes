# 02 — Motor de agendamento · Design

> Status: **Aprovado** · Implementa: `AGE-01` … `AGE-12`, `AGE-NF1` … `AGE-NF8`

## Visão geral

```
apps/server/src/
├── integrations/social/publishers/                        (AGE-07, AGE-NF8)
│   ├── social-publisher.ts        contrato: prepare · publish · verify · discardPrepared + erros
│   ├── instagram.publisher.ts     containers → media_publish (os dois caminhos de login)
│   ├── facebook.publisher.ts      feed · photos · videos da Página
│   ├── tiktok.publisher.ts        creator_info → init FILE_UPLOAD → upload → status
│   ├── youtube.publisher.ts       upload resumível com a privacidade final
│   └── fake.publisher.ts          só NODE_ENV=test: latência, falhas e "queda" configuráveis
├── integrations/storage/          + presignGet · readRange · openRead            (AGE-07.6, ADR-021)
├── modules/media/asset-probe.ts   mede largura, altura e duração (sem ffprobe)    (AGE-02.1, ADR-021)
├── modules/posts/
│   ├── posts.service.ts           criar · editar · agendar · cancelar · apagar · consultar  (AGE-01, 03, 04, 11)
│   ├── post-validation.ts         aplica as regras do shared + limites diários do banco      (AGE-02)
│   ├── targets.service.ts         nova tentativa · decisão sobre vencidos                    (AGE-08.5, 09.4)
│   ├── holds.service.ts           retém e libera destinos por conta                          (AGE-09)
│   ├── publish.processor.ts       filas publish-<rede>: prepare · publish · verify · discard (AGE-06, 07, 08, 10)
│   ├── post-failure-mail.ts       e-mail de falha (um por post por hora)                     (AGE-08.6)
│   └── posts-counter.ts           implementa ScheduledPostsCounter                           (AGE-09.5)
└── modules/scheduling/dispatcher.ts   a cada 5 s: reserva vencidos, prepara, recupera, retém (AGE-05, 06, 09, 10)

packages/shared/src/
├── post-rules.ts                  regras por rede e formato, versionadas; validateTarget()   (AGE-02.1, 02.3)
└── schemas/posts.ts
```

**Ciclo de um destino** (estados em `post_targets.status`):

```
DRAFT ──agendar──► SCHEDULED ──dispatcher (≤ 60 s antes)──► QUEUED ──worker──► PUBLISHING ─┬─► PUBLISHED
  │                  │  ▲                                     │  ▲                         ├─► RETRYING ──(1,2,5,10,30 min)──► QUEUED
  │                  │  └── conta volta (futuro) ── ON_HOLD ◄─┘  └── verify: não saiu ─────┤
  │                  └──cancelar──► CANCELED    (conta sem acesso;                         └─► FAILED (recusa, esgotou, incerto)
  └──cancelar──► CANCELED                        vencido > 30 min)
```

O banco é a fonte da verdade: horários, tentativas e prazos vivem em `post_targets`. O Redis só transporta jobs, e todo job perdido é recriado a partir do banco (ADR-020).

## Dados

Mudanças de schema, registradas em `data-model.md` (seção "Tabelas da spec 02") e criadas numa migration `<timestamp>_motor` com as políticas RLS e o gatilho de agregação:

| Tabela | Classe | Para quê |
| --- | --- | --- |
| `posts` | Tenant | Conteúdo-base, autor, versão, e status e horário agregados (AGE-01.1, 01.5) |
| `post_media` | Tenant | Mídias do post, em ordem (AGE-01.3) |
| `post_targets` | Tenant | Um destino por conta: formato, ajustes, status, horários, tentativas, resultado (AGE-01.1, 05.4, 07.5) |

Enums novos: `post_status` (`DRAFT`, `SCHEDULED`, `PUBLISHING`, `PUBLISHED`, `PARTIALLY_FAILED`, `FAILED`, `ON_HOLD`, `CANCELED`), `post_target_status` (`DRAFT`, `SCHEDULED`, `QUEUED`, `PUBLISHING`, `RETRYING`, `PUBLISHED`, `FAILED`, `ON_HOLD`, `CANCELED`), `post_format` (`PHOTO`, `CAROUSEL`, `REEL`, `TEXT`, `LINK`, `VIDEO`), `post_failure_reason` (`VALIDATION_FAILED`, `CONTENT_REJECTED`, `MEDIA_REJECTED`, `PLATFORM_UNAVAILABLE`, `PUBLISH_UNCONFIRMED`), `post_hold_reason` (`ACCOUNT_NEEDS_REAUTH`, `ACCOUNT_DISCONNECTED`, `OVERDUE`).

Pontos de projeto:
- **Status e horário do post são derivados** (AGE-01.5) por um gatilho `AFTER INSERT OR UPDATE OR DELETE` em `post_targets`, que recalcula `posts.status` e `posts.scheduled_at` (o menor `run_at` dos destinos não cancelados). Todos os caminhos que mudam um destino (api, worker, scheduler) ficam consistentes sem depender de cada service lembrar. Regra do agregado: todos `CANCELED` → `CANCELED`; algum `DRAFT` → `DRAFT`; algum `QUEUED`/`PUBLISHING`/`RETRYING` → `PUBLISHING`; algum `ON_HOLD` → `ON_HOLD`; algum `SCHEDULED` → `SCHEDULED`; sobrando só encerrados: todos `PUBLISHED` → `PUBLISHED`, todos `FAILED` → `FAILED`, misturados → `PARTIALLY_FAILED` (os `CANCELED` são ignorados quando há outros).
- **FKs compostas com `location_id`** (ADR-018): `post_media (post_id, location_id) → posts`, `post_media (asset_id, location_id) → assets`, `post_targets (post_id, location_id) → posts`, `post_targets (account_id, location_id) → social_accounts`. O banco recusa apontar para a conta ou a mídia de outra sub-conta.
- **`publish_state_enc`**: estado do envio, guardado pelo publisher (id do container do Instagram, `publish_id` do TikTok, URL da sessão de upload no YouTube), em JSON cifrado com o `SecretCipher`. A URL da sessão do YouTube dá acesso ao upload, então não fica em claro.
- **`attempt`** só cresce: a chave de idempotência dos jobs é `publish-<targetId>-<attempt>` (AGE-10.1). **`auto_retries`** conta as novas tentativas automáticas (0 a 5) e zera na nova tentativa manual.
- **Apagar é lógico** (`posts.deleted_at`, AGE-04.5): o histórico e o id na rede ficam para a coleta de métricas (spec 04).
- **Mídia apagada**: `post_media` tem `ON DELETE CASCADE` para `assets`, e o `DELETE` de asset da spec 00 passa a recusar com 409 `ASSET_IN_USE` enquanto houver post não apagado que use o asset com algum destino em `DRAFT`, `SCHEDULED`, `QUEUED`, `PUBLISHING`, `RETRYING`, `ON_HOLD` ou `FAILED`.
- **Medidas da mídia**: `assets.width`, `height` e `duration_ms` (já no schema, até hoje nulos) passam a ser preenchidos no servidor depois do `complete` (Regra 11, ADR-021).
- `crm_system` lê só colunas: `post_targets` (`id`, `location_id`, `account_id`, `platform`, `status`, `run_at`, `next_attempt_at`, `queued_at`, `lease_until`, `prepared_version`) e `posts` (`id`, `version`). Toda escrita do dispatcher passa pelo cliente do app, dentro do contexto da sub-conta.

## Permissões

Novas linhas em `packages/shared/permissions.ts`:

| Permissão | OWNER | ADMIN | MANAGER | EDITOR | VIEWER |
| --- | --- | --- | --- | --- | --- |
| `POSTS_VIEW` (listar, abrir) | ✔ | ✔ | ✔ | ✔ | ✔ |
| `POSTS_EDIT` (criar e editar rascunho, apagar rascunho) | ✔ | ✔ | ✔ | ✔ | — |
| `POSTS_PUBLISH` (agendar, publicar agora, editar agendado, cancelar, apagar, tentar de novo, decidir vencidos) | ✔ | ✔ | ✔ | — | — |

(AGE-01.4, AGE-03.5)

## Regras por rede (`packages/shared/post-rules.ts`)

Configuração versionada (`POST_RULES_VERSION`, data da conferência) usada pelo servidor e pelo front (AGE-02.3). Valores da documentação oficial vigente. A tarefa de cada rede reconfere antes de fechar e, se algo mudou, atualiza aqui e no Changelog.

| Rede · formato | Mídia | Legenda e campos | Outras regras |
| --- | --- | --- | --- |
| Instagram · `PHOTO` | 1 imagem **JPEG**, ≤ 8 MB, proporção 4:5 a 1,91:1 | ≤ 2.200 caracteres, ≤ 30 hashtags, ≤ 20 menções | 50 publicações pela API por conta em 24 h móveis (`DAILY_LIMIT`) |
| Instagram · `CAROUSEL` | 2 a 10 itens: imagem JPEG ≤ 8 MB ou vídeo MP4/MOV ≤ 60 s; proporção da primeira vale para todas | idem | idem (o carrossel conta como 1) |
| Instagram · `REEL` | 1 vídeo MP4/MOV, 3 s a 15 min, ≤ 300 MB | idem | idem |
| Facebook · `TEXT` | nenhuma | 1 a 63.206 caracteres | — |
| Facebook · `LINK` | nenhuma | ≤ 63.206; `options.link` URL `https` obrigatória | — |
| Facebook · `PHOTO` | 1 a 10 imagens JPEG/PNG ≤ 4 MB | ≤ 63.206 | — |
| Facebook · `VIDEO` | 1 vídeo MP4/MOV ≤ 1 GB, ≤ 240 min | ≤ 63.206 | — |
| TikTok · `VIDEO` | 1 vídeo MP4/MOV, 3 s até o máximo da conta (`max_video_post_duration_sec`, lido na preparação), ≤ 1 GB (limite da biblioteca) | ≤ 2.200 unidades UTF-16; `options.privacy` obrigatória e entre as opções da conta; `options.allowComments`, `allowDuet`, `allowStitch`; divulgação de conteúdo comercial (`options.brandContent`, `brandOrganic`) | App sem auditoria: só `SELF_ONLY` (a conta informa as opções) |
| YouTube · `VIDEO` | 1 vídeo MP4/MOV ≤ 1 GB (Shorts: vertical e ≤ 3 min, sem formato próprio) | `options.title` 1 a 100 caracteres, sem `<` `>`; descrição (a legenda) ≤ 5.000 bytes, sem `<` `>`; `options.tags` somando ≤ 500 caracteres; `options.privacy` (`PUBLIC`, `UNLISTED`, `PRIVATE`) e `options.madeForKids` obrigatórios | Cota do projeto (Regra 13); projeto sem auditoria do Google: vídeos ficam privados |

Formatos fora da tabela (Stories, foto no TikTok) são recusados com `FORMAT_NOT_SUPPORTED` (decisão da revisão do requirements). Cada regra declara como conta o texto (`codepoints`, `utf16` ou `utf8bytes`). Medida da mídia ausente (Regra 11 não conseguiu medir) → a regra daquela medida é pulada e a recusa da rede, se vier, vira `MEDIA_REJECTED` (AGE-08.3).

## API

Todas sob `/api/v1/locations/:locationId`, com o `LocationGuard` e o `PermissionsGuard` da spec 00. Escritas com o limite `posts_write`; leituras com `authenticated`.

| Método | Rota | Papel | Corpo / query | Resposta | Requisitos |
| --- | --- | --- | --- | --- | --- |
| GET | `/posts` | `POSTS_VIEW` | `ListPostsQuery` | `Paginated<PostSummary>` | AGE-11.1 |
| GET | `/posts/:postId` | `POSTS_VIEW` | — | `PostDetail` | AGE-11.2, 11.3 |
| POST | `/posts` | `POSTS_EDIT` (com `schedule`: `POSTS_PUBLISH`) | `CreatePostBody` | 201 `PostDetail` | AGE-01.1–01.4, 02.1, 02.2, 03.1–03.5 |
| PATCH | `/posts/:postId` | `POSTS_EDIT` em rascunho; `POSTS_PUBLISH` nos demais | `UpdatePostBody` | `PostDetail` | AGE-04.1–04.3, 01.2, 01.3, 02.2 |
| POST | `/posts/:postId/schedule` | `POSTS_PUBLISH` | `ScheduleBody` | `PostDetail` | AGE-03.1–03.4, 02.1, 02.2, 06.3 |
| POST | `/posts/:postId/cancel` | `POSTS_PUBLISH` | — | `PostDetail` | AGE-04.2, 04.4 |
| DELETE | `/posts/:postId` | `POSTS_EDIT` em rascunho; `POSTS_PUBLISH` nos demais | — | 204 | AGE-04.5 |
| POST | `/posts/:postId/targets/:targetId/retry` | `POSTS_PUBLISH` | — | `PostDetail` | AGE-08.5 |
| POST | `/posts/:postId/targets/:targetId/resolve` | `POSTS_PUBLISH` | `ResolveOverdueBody` | `PostDetail` | AGE-09.4 |

O `disconnect-preview` da spec 01 continua igual; muda só a implementação do `ScheduledPostsCounter` (AGE-09.5).

## Schemas (packages/shared)

```ts
// packages/shared/src/schemas/posts.ts
export const PostFormat = z.enum(['PHOTO', 'CAROUSEL', 'REEL', 'TEXT', 'LINK', 'VIDEO']);
export const PostStatus = z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHING', 'PUBLISHED', 'PARTIALLY_FAILED', 'FAILED', 'ON_HOLD', 'CANCELED']);
export const PostTargetStatus = z.enum(['DRAFT', 'SCHEDULED', 'QUEUED', 'PUBLISHING', 'RETRYING', 'PUBLISHED', 'FAILED', 'ON_HOLD', 'CANCELED']);

const Caption = z.string().max(65_000);   // o limite de cada rede é da validação (AGE-02)

// Opções por rede: objeto estrito por plataforma; a validação confere o que é obrigatório no formato.
export const FacebookOptions = z.object({ link: z.string().url().max(2048).optional() }).strict();
export const TikTokOptions = z.object({
  privacy: z.enum(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY']).optional(),
  allowComments: z.boolean().default(true),
  allowDuet: z.boolean().default(false),
  allowStitch: z.boolean().default(false),
  brandContent: z.boolean().default(false),
  brandOrganic: z.boolean().default(false),
}).strict();
export const YouTubeOptions = z.object({
  title: z.string().max(100).optional(),
  privacy: z.enum(['PUBLIC', 'UNLISTED', 'PRIVATE']).optional(),
  madeForKids: z.boolean().optional(),
  tags: z.array(z.string().max(100)).max(30).optional(),
}).strict();
export const InstagramOptions = z.object({}).strict();

export const TargetInput = z.object({
  accountId: z.string().uuid(),
  format: PostFormat,
  captionOverride: Caption.nullable().default(null),
  options: z.union([FacebookOptions, TikTokOptions, YouTubeOptions, InstagramOptions]).default({}),
}).strict();                      // a união é resolvida pela plataforma da conta no service

export const ScheduleInput = z.union([
  z.object({ at: z.string().datetime({ offset: true }) }).strict(),   // truncado ao minuto
  z.object({ now: z.literal(true) }).strict(),
]);

export const CreatePostBody = z.object({
  caption: Caption.default(''),
  mediaAssetIds: z.array(z.string().uuid()).max(10).default([]),
  targets: z.array(TargetInput).min(1).max(25),
  schedule: ScheduleInput.optional(),
}).strict();

export const UpdatePostBody = z.object({
  version: z.number().int().positive(),
  caption: Caption.optional(),
  mediaAssetIds: z.array(z.string().uuid()).max(10).optional(),
  targets: z.array(TargetInput).min(1).max(25).optional(),   // lista completa: entra, sai, muda
}).strict();

export const ScheduleBody = ScheduleInput;
export const ResolveOverdueBody = z.union([
  z.object({ action: z.literal('PUBLISH_NOW') }).strict(),
  z.object({ action: z.literal('RESCHEDULE'), at: z.string().datetime({ offset: true }) }).strict(),
  z.object({ action: z.literal('CANCEL') }).strict(),
]);

export const ListPostsQuery = z.object({
  from: IsoDate.optional(),                  // datas no fuso da sub-conta (AGE-11.1)
  to: IsoDate.optional(),                    // inclusive; intervalo ≤ 93 dias
  status: z.array(PostStatus).max(8).optional(),
  accountId: z.string().uuid().optional(),
  platform: SocialPlatform.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export interface PostIssue { code: PostIssueCode; field: string; message: string }   // message em pt-BR
export type PostIssueCode =
  | 'FORMAT_NOT_SUPPORTED' | 'CAPTION_TOO_LONG' | 'CAPTION_REQUIRED' | 'TOO_MANY_HASHTAGS' | 'TOO_MANY_MENTIONS'
  | 'MEDIA_COUNT' | 'MEDIA_TYPE' | 'MEDIA_TOO_LARGE' | 'MEDIA_DURATION' | 'MEDIA_ASPECT'
  | 'FIELD_REQUIRED' | 'FIELD_INVALID' | 'DAILY_LIMIT';

export interface PostTargetView {
  id: string; accountId: string; platform: SocialPlatform; accountName: string; format: PostFormat;
  captionOverride: string | null; options: Record<string, unknown>;
  status: PostTargetStatus; runAt: string | null;
  holdReason: 'ACCOUNT_NEEDS_REAUTH' | 'ACCOUNT_DISCONNECTED' | 'OVERDUE' | null;
  failureReason: 'VALIDATION_FAILED' | 'CONTENT_REJECTED' | 'MEDIA_REJECTED' | 'PLATFORM_UNAVAILABLE' | 'PUBLISH_UNCONFIRMED' | null;
  failureMessage: string | null;            // pt-BR, nunca o texto cru da rede (AGE-08.3)
  attempts: number; publishedAt: string | null; permalink: string | null;
}
export interface PostSummary {
  id: string; status: PostStatus; scheduledAt: string | null; captionPreview: string;  // 140 caracteres
  thumbnailAssetId: string | null; targets: Pick<PostTargetView, 'id' | 'accountId' | 'platform' | 'status'>[];
  createdBy: { id: string; name: string }; updatedAt: string;
}
export interface PostDetail extends Omit<PostSummary, 'targets' | 'captionPreview'> {
  version: number; caption: string; mediaAssetIds: string[]; targets: PostTargetView[];
}
```

Também no shared: `validateTarget(input, rules) → PostIssue[]` (função pura, a mesma no front e no servidor), `POST_FAILURE_MESSAGES` e `POST_HOLD_MESSAGES` (textos pt-BR) e `RATE_LIMITS.posts_write = { limit: 120, ttlMs: 60_000, key: 'user+location' }`.

## Regras e algoritmos

**1. Criar e editar** (AGE-01.1–01.4, 04.1–04.3), numa `tenantTransaction`:
1. Contas: `SELECT` em `social_accounts` com os ids pedidos (o RLS esconde as de outra sub-conta). Faltou alguma → 404 `SOCIAL_ACCOUNT_NOT_FOUND`. `accountId` repetido → 400 `DUPLICATE_TARGET` (antes de ir ao banco).
2. Mídias: `SELECT` em `assets` pelos ids. Faltou → 404 `ASSET_NOT_FOUND`; alguma `PENDING` → 409 `ASSET_NOT_READY`.
3. `options` é conferido com o schema da plataforma da conta (`FacebookOptions` etc.); outro formato → 400 `VALIDATION_ERROR`.
4. **Criar**: `posts` com `version = 1` e destinos `DRAFT` com `run_at = null`. Rascunho não passa pelas regras da rede (AGE-01.4). Com `schedule`, segue a Regra 2 na mesma transação (exige `POSTS_PUBLISH`).
5. **Editar**: `SELECT … FOR UPDATE` no post e nos destinos. `version` diferente → 409 `POST_VERSION_CONFLICT`. Papel: EDITOR só edita post com todos os destinos `DRAFT` (senão 403 `FORBIDDEN`).
6. Bloqueio (AGE-04.2): mudar legenda-base ou mídias exige que **todos** os destinos não cancelados estejam em `DRAFT`, `SCHEDULED`, `ON_HOLD` ou `FAILED`; mudar, tirar ou incluir um destino exige que ele esteja nesses estados (ou seja novo). Senão → 409 `POST_LOCKED`, com `details.targets` dos bloqueados. Destino tirado é apagado se `DRAFT` e cancelado nos demais.
7. Destinos `SCHEDULED`, `ON_HOLD` ou `FAILED` editados passam de novo pela validação (Regra 3); falhou → 422 `POST_VALIDATION_FAILED` e nada é gravado. Destino novo num post agendado entra `SCHEDULED` no mesmo horário do post, com as regras da Regra 2 (conta `ACTIVE`).
8. `version += 1`. A preparação feita para a versão anterior deixa de valer: o dispatcher prepara de novo (Regra 6) e, se havia upload antecipado, enfileira `discard-prepared` com o estado antigo (AGE-04.3).
9. Auditoria `post.created` / `post.updated` com ids, formatos e contas (sem legenda).

**2. Agendar e publicar agora** (AGE-03.1–03.4, 06.3), numa `tenantTransaction`:
1. Destinos afetados: os `DRAFT`, `SCHEDULED` e `ON_HOLD` do post. Algum `QUEUED`, `PUBLISHING` ou `RETRYING` → 409 `POST_LOCKED`. Nenhum afetado → 409 `POST_LOCKED`.
2. `at` truncado ao minuto. `at < now` → 422 `SCHEDULE_IN_PAST` (com 60 s de folga para o relógio do navegador: `at < now - 60 s`); `at > now + 365 dias` → 422 `SCHEDULE_TOO_FAR`. `now: true` → `at = now`.
3. Contas dos destinos afetados com `status ≠ ACTIVE` → 409 `ACCOUNT_NOT_ACTIVE`, `details.accounts = [{ accountId, name, status }]` (AGE-03.3).
4. Validação de todos os afetados (Regra 3). Algum problema → 422 `POST_VALIDATION_FAILED` e nenhum destino muda (AGE-02.2).
5. `UPDATE post_targets SET status = 'SCHEDULED', run_at = $at, hold_reason = null, auto_retries = 0` nos afetados.
6. Depois do commit, se `at ≤ now + 10 min`: chama `Dispatcher.kick(locationId, targetIds)`, que roda as Regras 5 e 6 só para esses destinos, sem esperar o próximo ciclo (AGE-06.3).
7. Auditoria `post.scheduled` (ou `post.rescheduled` se já havia horário) com `at` e a lista de destinos.

**3. Validação** (AGE-02.1, 02.2, NF5): `validateTarget` do shared com a legenda efetiva (`captionOverride ?? caption`), as mídias com tipo, tamanho e medidas, o formato e as opções. O servidor soma o **limite diário** do Instagram: conta destinos da mesma conta com `run_at` em `(at - 24 h, at]` e status `SCHEDULED`, `QUEUED`, `PUBLISHING`, `RETRYING` ou `PUBLISHED`; com 50 ou mais → `DAILY_LIMIT`. O erro sai como `details.targets = [{ accountId, targetId?, issues: PostIssue[] }]`.

**4. Cancelar e apagar** (AGE-04.4, 04.5): cancelar marca `CANCELED` os destinos `DRAFT`, `SCHEDULED` e `ON_HOLD`; se algum estiver `QUEUED`, `PUBLISHING` ou `RETRYING`, nada muda e responde 409 `POST_LOCKED` (o usuário vê o que bloqueia). Apagar exige todos os destinos em `DRAFT`, `PUBLISHED`, `FAILED` ou `CANCELED` (senão 409 `POST_NOT_DELETABLE`); grava `deleted_at`, que esconde o post da lista e do detalhe (404). Os dois enfileiram `discard-prepared` quando havia upload antecipado. Auditoria `post.canceled` / `post.deleted`.

**5. Despacho** (AGE-05.1–05.3, 09.1, 10.1, NF1, NF4): `Dispatcher.tick()` a cada 5 s, só na instância dona da trava do scheduler (FND-12.3):
1. Leitura com o cliente de sistema (só ids): destinos `SCHEDULED` com `run_at ≤ now + 60 s` e `RETRYING` com `next_attempt_at ≤ now + 60 s`, em ordem de horário, até 500.
2. Para cada sub-conta, no cliente do app com `runInTenant`, uma reserva condicional:
   ```sql
   UPDATE post_targets t SET status = 'QUEUED', attempt = attempt + 1, queued_at = now()
   FROM social_accounts a
   WHERE t.id = ANY($ids) AND a.id = t.account_id AND a.status = 'ACTIVE'
     AND ((t.status = 'SCHEDULED' AND t.run_at <= now() + interval '60 seconds' AND t.run_at >= now() - interval '30 minutes')
       OR (t.status = 'RETRYING' AND t.next_attempt_at <= now() + interval '60 seconds'))
   RETURNING t.id, t.attempt, t.platform, coalesce(t.next_attempt_at, t.run_at) AS due
   ```
   (escrito com `Prisma.sql`/`$queryRaw` parametrizado, ADR-004; os posts dos destinos são travados antes, em ordem de id, e a reserva de um `SCHEDULED` limpa um `next_attempt_at` antigo, que senão adiantaria o atraso do job). Uma edição concorrente segura a linha (`FOR UPDATE` da Regra 1); a reserva espera e reavalia o `WHERE`, então um horário mudado não é despachado.
3. Para cada linha reservada: job `publish` na fila da rede, `jobId = publish-<id>-<attempt>`, `delay = max(0, due - now)`.
4. Retenção de segurança (AGE-09.1): `SCHEDULED`/`RETRYING`/`QUEUED` de conta que não está `ACTIVE` → `ON_HOLD` com o motivo da conta (Regra 9). Cobre uma transição que o gancho da Regra 9 tenha perdido.
5. Vencidos (AGE-05.3): `SCHEDULED` com `run_at < now - 30 min` → `ON_HOLD`, `hold_reason = 'OVERDUE'`; auditoria `post_target.held` com autor sistema.
6. Recuperação de jobs perdidos (Redis reiniciado, scheduler caiu entre reservar e enfileirar): `QUEUED` com `queued_at < now - 2 min` e vencido há mais de 60 s → enfileira de novo com o **mesmo** `jobId` (o BullMQ ignora id que já existe; jobs concluídos ficam 24 h para isso; um job que falhou antes de reservar volta com `retry`). `PUBLISHING` com `lease_until < now` → job `verify` (`jobId = verify-<id>-<attempt>-<lease_until em ms>`: um por prazo vencido; um worker que cai no meio da verificação deixa um prazo novo, que ganha job novo).
7. Preparação (Regra 6): `SCHEDULED` com `run_at ≤ now + 10 min` e `prepared_version` diferente de `posts.version` → job `prepare` (`jobId = prepare-<id>-<version>`).
8. Cada passo grava o tempo do ciclo no log (`dispatcher_tick_ms`) e quantos itens tratou.

**6. Preparação antecipada** (AGE-06.1–06.3, 02.4), job `prepare`, sem mudar o status:
1. Relê o destino; só segue se `SCHEDULED` e a versão do post for a do job.
2. `getCredentials(accountId)` (spec 01): `AccountNotUsableError` → Regra 9 (retém). Erro de autorização da rede → conta `NEEDS_REAUTH` e destino `ON_HOLD`, como na Regra 7.6.
3. Valida de novo: `validateTarget` e, onde a rede tem regras que dependem da conta, `publisher.liveIssues` (no TikTok, `creator_info` dá privacidades e duração máxima). Não passa → `FAILED`, `VALIDATION_FAILED`, mensagem dos problemas; e-mail da Regra 10.
4. Upload antecipado onde a rede permite: Instagram cria os containers e espera `FINISHED`. O YouTube não prepara: mudar a privacidade e apagar o vídeo exigem o escopo `youtube.force-ssl`, que a conexão não pede; o vídeo sobe no horário. Grava `publish_state_enc` e `prepared_version` na mesma transação que confere que o destino continua `SCHEDULED` na mesma versão; se mudou, descarta o que acabou de preparar.
5. Erro temporário → o job tenta de novo (3 vezes, 1 min); depois desiste em silêncio e a publicação faz o caminho completo (AGE-06.2).

**7. Publicação** (AGE-07, 08, 10.1), job `publish { locationId, targetId, attempt }` na fila da rede:
1. Reserva do envio: `UPDATE post_targets SET status = 'PUBLISHING', lease_until = now() + interval '5 minutes', started_at = coalesce(started_at, now()), send_started_at = null WHERE id = $id AND status = 'QUEUED' AND attempt = $attempt RETURNING …`. Nenhuma linha → job antigo ou repetido, termina sem fazer nada (AGE-10.1).
2. `getCredentials` → conta sem acesso: volta a `ON_HOLD` (nada foi enviado).
3. Valida de novo (rápido, sem rede). Monta a mídia: link de leitura assinado de 1 h para Instagram e Facebook (a rede baixa do nosso storage, AGE-07.6) e leitura em partes do storage para TikTok e YouTube (upload pelo servidor).
4. Antes da primeira chamada que **cria** algo visível na rede, grava `send_started_at = now()`. Depois de cada resposta que dá uma referência (container publicado, `publish_id`, sessão de upload, id do vídeo), grava em `publish_state_enc` na hora. Enquanto trabalha, renova `lease_until` a cada 60 s.
5. Sucesso → `PUBLISHED`, `external_id`, `permalink`, `published_at`; apaga `publish_state_enc`; auditoria `post_target.published`.
6. Erros (`social-publisher.ts`):
   - `ProviderTemporaryError` **antes** de `send_started_at` → Regra 8 (nova tentativa);
   - `ProviderTemporaryError` ou queda **depois** de `send_started_at` → `PublishUncertainError` → Regra 7 de verificação;
   - `ProviderRejectedError(kind, messageKey)` → `FAILED`, `CONTENT_REJECTED` ou `MEDIA_REJECTED`, mensagem de `POST_FAILURE_MESSAGES[messageKey]` (AGE-08.3);
   - `ProviderAuthError(reason)` → `HealthService.markGrantNeedsReauth` (Regra 6 da spec 01) e o destino volta a `ON_HOLD` (AGE-08.4); o gancho da Regra 9 retém os demais.
7. Instante de cada passo no destino (`run_at`, `started_at`, `published_at`) e no log `publish_lag_ms = started_at - due` (AGE-05.4, NF1).

**7b. Verificação antes de repetir** (AGE-10.2, 10.3), job `verify`:
1. Reserva igual à do passo 7.1 (status `PUBLISHING` com `lease_until < now`, renova o prazo).
2. `send_started_at` nulo → nada foi enviado: Regra 8.
3. Senão, `publisher.verify(estado)`:
   - `PUBLISHED(resultado)` → `PUBLISHED` com os dados achados;
   - `NOT_PUBLISHED` → Regra 8 (é seguro repetir);
   - `IN_PROGRESS` → `lease_until = now + 1 min`, e o dispatcher manda outro `verify` quando vencer, até 30 min desde `send_started_at`; depois, `UNKNOWN`;
   - `UNKNOWN` → `FAILED`, `PUBLISH_UNCONFIRMED`, "Confira na rede antes de tentar de novo" (AGE-10.3); e-mail da Regra 10.
   - Sem como consultar (conta sem acesso, erro de autorização, erro inesperado) → `UNKNOWN`; erro de autorização também marca `NEEDS_REAUTH`. Erro temporário da rede → `IN_PROGRESS`.

| Rede | Ponto sem volta | Como verifica |
| --- | --- | --- |
| Instagram | `media_publish` | Estado do container: `PUBLISHED` → acha a mídia em `/{ig-user}/media` (últimas 25, pela legenda e pelo horário) para o id e o link; `FINISHED` → `NOT_PUBLISHED`; sem container → `NOT_PUBLISHED` |
| Facebook | `POST /feed`, `/photos`, `/videos` | `/{page}/published_posts` desde `send_started_at - 1 min`, pela mensagem exata: achou → `PUBLISHED`; não achou → `UNKNOWN` (não há como provar que não saiu) |
| TikTok | fim do upload depois do `init` | `publish/status/fetch` com o `publish_id`: `PUBLISH_COMPLETE` → `PUBLISHED`; `FAILED` → `NOT_PUBLISHED`; em processamento → `IN_PROGRESS`; sem `publish_id` → `NOT_PUBLISHED` (sem upload, nada sai) |
| YouTube | última parte do upload | Sessão de upload (`PUT` com `Content-Range: bytes */N`): completa → id do vídeo (recusado na chegada → `NOT_PUBLISHED`, e a nova tentativa registra o motivo); incompleta → retoma o upload (não duplica); sessão vencida sem id → `UNKNOWN` |

**8. Novas tentativas** (AGE-08.1, 08.2, 08.5): `auto_retries < 5` → `RETRYING`, `next_attempt_at = now + [1, 2, 5, 10, 30][auto_retries] min`, `auto_retries += 1`, auditoria `post_target.retrying`; o dispatcher reserva de novo com `attempt + 1`. Com 5 → `FAILED`, `PLATFORM_UNAVAILABLE`; e-mail da Regra 10. Nova tentativa manual: só de `FAILED` (senão 409 `POST_NOT_RETRYABLE`), conta `ACTIVE` (senão `ACCOUNT_NOT_ACTIVE`), validação (Regra 3); vira `SCHEDULED` com `run_at = now`, `auto_retries = 0`, `failure_* = null`, e `Dispatcher.kick`. Auditoria `post_target.retried`. As tentativas ficam no BullMQ sem `attempts` próprios: quem decide repetir é o banco (sobrevive à perda do Redis).

**9. Retenção** (AGE-09.1–09.3, CON-08.3): a spec 01 ganha a interface `AccountStatusListener` (como o `ScheduledPostsCounter`), chamada **na mesma transação** que muda o status da conta em `markNeedsReauth`, `disconnect` e na confirmação da seleção/reconexão:
- `onUnusable(tx, accountIds, status)`: destinos dessas contas em `SCHEDULED`, `QUEUED` e `RETRYING` → `ON_HOLD`, `hold_reason = ACCOUNT_NEEDS_REAUTH` ou `ACCOUNT_DISCONNECTED`. Os `PUBLISHING` terminam pelo caminho normal (a rede recusa → Regra 7.6).
- `onActive(tx, accountIds)` (AGE-09.2, 09.3): retidos por conta com `run_at > now` → `SCHEDULED`; com `run_at ≤ now` → continuam `ON_HOLD` com `hold_reason = OVERDUE` (AGE-09.3).
- Auditoria `post_target.held` / `post_target.released` (autor sistema, contagem e ids, sem conteúdo).
- Decisão sobre vencidos (AGE-09.4): `resolve` só aceita destino `ON_HOLD` com `OVERDUE` (senão 409 `POST_NOT_RETRYABLE`): `PUBLISH_NOW` e `RESCHEDULE` seguem a Regra 2 só para esse destino; `CANCEL` → `CANCELED`. Auditoria `post_target.overdue_resolved` com a ação.
- Contagem do aviso de desconexão (AGE-09.5): posts distintos com destino da conta em `SCHEDULED`, `QUEUED`, `RETRYING` ou `ON_HOLD`.

**10. E-mail de falha** (AGE-08.6): quando um destino vai a `FAILED` pelo sistema, `SET post-failed-mail:<postId> 1 NX EX 3600` no Redis; se gravou, enfileira `mail/post-failed { agencyId, locationId, postId }` com `delay` de 60 s (junta falhas do mesmo post no mesmo minuto). O worker lê na hora os destinos `FAILED` do post e manda ao autor (se ativo e ainda com acesso à sub-conta) e aos MANAGERs da sub-conta (`RecipientsService.postFailed`), com rede, conta, motivo em pt-BR e o link `APP_URL/l/{locationId}/posts/{postId}` (a tela é da spec 03). Destino que não está mais `FAILED` na hora do envio (nova tentativa manual) fica fora; sem nenhum, não há e-mail. Redis fora: o e-mail sai na hora, do próprio worker, sem a trava nem a fila (melhor repetir que não avisar).

**11. Medidas da mídia** (AGE-02.1, ADR-021): depois do `complete`, job `media/asset-probe { assetId }`: lê até 64 KB do início do objeto (imagens: cabeçalhos JPEG `SOFn`, PNG `IHDR`, WebP `VP8`/`VP8L`/`VP8X`) e, nos vídeos, percorre as caixas MP4/MOV por leituras parciais até achar `moov` → `mvhd` (duração) e o `tkhd` da faixa de vídeo (largura e altura, com rotação). Grava `width`, `height` e `duration_ms`. Não reconheceu → deixa nulo (a regra é pulada, ver "Regras por rede"). Sem dependência nova.

**12. Limites de saída** (AGE-NF5): concorrência por fila (`PUBLISH_CONCURRENCY_<REDE>`, padrão Instagram 8, Facebook 8, TikTok 4, YouTube 2) e o limitador do BullMQ por fila (teto do app inteiro, `PUBLISH_QUEUE_RATE_<REDE>`, padrão Instagram e Facebook 600, TikTok 60, YouTube 20 jobs por minuto). Os limites das redes são por conta; o teto da fila é só a margem do app e não pode segurar o pico do AGE-NF4 (500 destinos no mesmo minuto). Por conta, um contador no Redis (`publish-rate:<accountId>`, janela de 60 s: TikTok 6, demais 30): estourou → o job volta para a fila com atraso (`DelayedError`), sem gastar tentativa. A cota diária do Instagram é conferida na validação (Regra 3) e na preparação (`content_publishing_limit`).

**13. Cota do YouTube**: o upload custa 1.600 unidades e a cota padrão do projeto é 10.000 por dia (≈ 6 vídeos por dia para a agência inteira). Pedir aumento faz parte do M0 (`revisoes-plataformas.md`). `quotaExceeded` é erro temporário (Regra 8); se esgotar as tentativas, `PLATFORM_UNAVAILABLE`. Sem preparação antecipada no YouTube, cada publicação gasta só o upload.

**14. Auditoria** (AGE-12.1, 12.2): ações do usuário `post.created`, `post.updated`, `post.scheduled`, `post.rescheduled`, `post.canceled`, `post.deleted`, `post_target.retried`, `post_target.overdue_resolved`; do sistema (`userId` nulo) `post_target.published`, `post_target.failed`, `post_target.retrying`, `post_target.held`, `post_target.released`. `data` montado com campos escolhidos (`postId`, `targetIds`, `accountId`, `platform`, `format`, `at`, `reason`, `action`), nunca com legenda, opções, `publish_state_enc` ou link assinado; o `redactForAudit` continua de rede de segurança. Transições em lote (retenção de uma conta) viram uma linha com a lista de ids.

**15. Segredos e logs** (AGE-NF6): jobs levam só `locationId`, `agencyId` e ids. Links assinados de leitura vencem em 1 h e não aparecem em logs (o `http.ts` já omite URL e corpo). `publish_state_enc` cifrado. Auditoria sem legenda, sem token e sem URL.

## Jobs e eventos

| Fila | Job | Quem enfileira | Tenant | Retry | Requisitos |
| --- | --- | --- | --- | --- | --- |
| `publish-instagram`, `publish-facebook`, `publish-tiktok`, `publish-youtube` | `publish` `{ targetId, attempt }` | dispatcher, `kick` | sub-conta | nenhum no BullMQ (Regra 8 no banco) | AGE-05, 07, 08, 10.1 |
| idem | `prepare` `{ targetId, version }` | dispatcher, `kick` | sub-conta | 3, 1 min | AGE-06 |
| idem | `verify` `{ targetId, attempt }` | dispatcher, o próprio `verify` | sub-conta | nenhum no BullMQ: erro temporário da rede conta como `IN_PROGRESS`; com erro inesperado, o dispatcher manda outro quando o prazo vencer de novo | AGE-10.2, 10.3 |
| idem | `discard-prepared` `{ targetId, accountId, preparedVersion, stateEnc }` (estado cifrado; `jobId = discard-<id>-<preparedVersion>`) | Regras 1.8 e 4 | sub-conta | 5, exponencial 1 min | AGE-04.3 |
| `mail` | `post-failed` `{ postId }` | Regra 10 | sub-conta | 5, exponencial 30 s | AGE-08.6 |
| `media` | `asset-probe` `{ assetId }` | `complete` do asset | sub-conta | 3 | AGE-02.1 |

- Ids sem `:`. Todo payload leva `locationId` e `agencyId` (CLAUDE.md). Jobs concluídos ficam 24 h (`removeOnComplete: { age: 86400 }`) para a deduplicação por `jobId` da Regra 5.6.
- O dispatcher roda no `scheduler` (`modules/scheduling/dispatcher.ts`), com o próprio intervalo de 5 s ao lado do heartbeat, e espera o ciclo em andamento no desligamento (como as varreduras da spec 01).

## Erros

| Código | HTTP | Quando |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | zod falhou; `options` que não é da plataforma da conta; intervalo da lista > 93 dias |
| `DUPLICATE_TARGET` | 400 | mesma conta duas vezes no post (AGE-01.2) |
| `FORBIDDEN` | 403 | EDITOR/VIEWER agendando, publicando, cancelando, tentando de novo ou editando post não rascunho (AGE-03.5) |
| `LOCATION_NOT_FOUND` | 404 | sub-conta inexistente ou sem acesso |
| `POST_NOT_FOUND` | 404 | post ou destino inexistente, apagado ou de outra sub-conta (AGE-11.3) |
| `SOCIAL_ACCOUNT_NOT_FOUND` | 404 | conta de destino inexistente ou de outra sub-conta (AGE-01.2) |
| `ASSET_NOT_FOUND` | 404 | mídia inexistente ou de outra sub-conta (AGE-01.3) |
| `ASSET_NOT_READY` | 409 | mídia ainda `PENDING` (AGE-01.3) |
| `ACCOUNT_NOT_ACTIVE` | 409 | agendar, publicar ou tentar de novo com conta que não está `ACTIVE`, com `details.accounts` (AGE-03.3) |
| `POST_LOCKED` | 409 | editar, agendar ou cancelar destino que já saiu para publicação, com `details.targets` (AGE-04.2) |
| `POST_VERSION_CONFLICT` | 409 | edição com `version` antiga (outra pessoa salvou antes) |
| `POST_NOT_RETRYABLE` | 409 | nova tentativa de destino que não está `FAILED`; `resolve` de destino que não está `ON_HOLD`/`OVERDUE` (AGE-08.5, 09.4) |
| `POST_NOT_DELETABLE` | 409 | apagar post com destino agendado, retido ou em publicação (AGE-04.5) |
| `ASSET_IN_USE` | 409 | apagar mídia usada por post não encerrado (regra nova no `DELETE` da spec 00) |
| `LOCATION_ARCHIVED` | 409 | escrita em sub-conta arquivada |
| `POST_VALIDATION_FAILED` | 422 | algum destino não cabe na rede, com `details.targets[].issues` (AGE-02.2) |
| `SCHEDULE_IN_PAST` | 422 | horário no passado (AGE-03.2) |
| `SCHEDULE_TOO_FAR` | 422 | horário a mais de 365 dias (AGE-03.2) |
| `RATE_LIMITED` | 429 | limite `posts_write` ou geral (AGE-NF7) |

Motivos gravados no destino (não são respostas HTTP): `VALIDATION_FAILED`, `CONTENT_REJECTED`, `MEDIA_REJECTED`, `PLATFORM_UNAVAILABLE`, `PUBLISH_UNCONFIRMED` (falha) e `ACCOUNT_NEEDS_REAUTH`, `ACCOUNT_DISCONNECTED`, `OVERDUE` (retenção), com texto pt-BR no shared.

## Front

Esta spec não cria telas (composer, calendário, lista e detalhe são da spec 03). Muda só:
- o diálogo de desconexão (CON-08.1) passa a mostrar a contagem real; o texto atual ("N posts agendados ficarão retidos até reconectar") já serve (AGE-09.5);
- `api-client` ganha as funções e chaves de cache de posts (`['posts', locationId, filtros]`, `['post', locationId, postId]`) para a spec 03 usar, com testes de contrato.

## Variáveis de ambiente

`PUBLISH_CONCURRENCY_INSTAGRAM`, `_FACEBOOK`, `_TIKTOK`, `_YOUTUBE` e `PUBLISH_QUEUE_RATE_INSTAGRAM`, `_FACEBOOK`, `_TIKTOK`, `_YOUTUBE` (opcionais, com os padrões da Regra 12). As credenciais dos apps são as da spec 01. O storage precisa de endereço público para a Meta baixar a mídia (`STORAGE_PUBLIC_ENDPOINT`, só para assinar links de leitura): em produção, o domínio do R2 ou do RustFS pelo Caddy (ADR-016); em dev, o túnel. Sem ele, Instagram e Facebook ficam "não configurados para publicar" e a preparação falha com mensagem clara.

## Testes

| Nível | O que cobre | Requisitos |
| --- | --- | --- |
| Unit (shared) | schemas (strict, união de opções, `ScheduleInput`, limites); `validateTarget` para cada linha da tabela de regras (legenda por `codepoints`/`utf16`/`utf8bytes`, contagem e tipo de mídia, tamanho, duração, proporção, campos obrigatórios, formato não suportado, medida ausente pulada); `can()` com as permissões novas; agregação do status do post (mesma tabela do gatilho, como função pura de referência) | AGE-02.1, 02.3, 01.5, 03.5 |
| Unit (server) | medição de JPEG, PNG, WebP, MP4 e MOV (com `moov` no fim e vídeo girado) a partir de arquivos de amostra; mapas de erro → motivo de cada publisher; sequência 1, 2, 5, 10, 30 min | AGE-02.1, 08.1, 08.3 |
| Contrato dos publishers | cada publisher contra respostas gravadas (`test/fixtures/social/<rede>/publish-*`): caminho feliz por formato, recusa de mídia, recusa de conteúdo, erro de acesso, 5xx, `verify` em cada estado da tabela da Regra 7b; nenhuma rede real | AGE-07.*, 08.3, 10.2, NF8 |
| Integração (Testcontainers, publisher falso) | criar rascunho sem validação; agendar com e sem problemas (nada muda se um destino falha); passado, longe demais, conta não `ACTIVE`; EDITOR recusado; editar até `QUEUED` e `POST_LOCKED` depois; edição concorrente com a reserva; conflito de versão; cancelar; apagar e esconder; publicar agora; preparação aos 10 min, descarte ao editar, caminho completo quando a preparação falha; nova tentativa automática com relógio falso e `PLATFORM_UNAVAILABLE` depois da 5ª; recusa → `FAILED` com mensagem pt-BR; erro de acesso → conta `NEEDS_REAUTH` e destinos retidos; retenção e liberação por `NEEDS_REAUTH`, desconexão e reconexão, com vencidos em `OVERDUE`; `resolve` nas três ações; vencidos há mais de 30 min depois de parada; nova tentativa manual; e-mail de falha uma vez por hora com dois destinos; contagem do aviso de desconexão; auditoria de cada ação; `ASSET_IN_USE` | AGE-01.*, 02.2, 02.4, 03.*, 04.*, 05.2, 05.3, 06.*, 08.*, 09.*, 11.*, 12.* |
| **Isolamento** | todas as rotas novas na tabela da suíte (A lê, edita, agenda, cancela, apaga, tenta de novo e resolve post de B → 404); destino com conta ou mídia de B → 404 | AGE-01.2, 01.3, 11.3, NF7 |
| **RLS** | `rls-coverage` com as três tabelas; FK composta recusa destino com conta de outra sub-conta mesmo sem RLS; `crm_system` sem acesso às colunas de conteúdo | AGE-NF7 |
| **Rate limit** | `posts_write` estoura no valor certo | AGE-NF7 |
| Segurança | busca de token, link assinado e legenda em logs, auditoria e payloads de job → nada; `publish_state_enc` cifrado | AGE-NF6, 12.2 |
| **Caos** (processos reais: api, 2 workers e scheduler como processos filhos, Postgres e Redis em contêiner) | 1.000 destinos no mesmo minuto com o publisher falso registrando cada post "na rede"; derrubar (`SIGKILL`) um worker no meio do envio, o scheduler durante o despacho e reiniciar o Redis com jobs na fila; ao final: cada destino publicado **exatamente uma vez** ou `PUBLISH_UNCONFIRMED`, nenhum perdido | AGE-10.*, 05.1, NF3 |
| **Carga** | 500 destinos no mesmo minuto, publisher falso com 200 ms de latência: p99 de `publish_lag_ms` ≤ 60 s; 1.000 destinos por hora por 3 horas sem acúmulo | AGE-NF1, NF2, NF4, 05.4 |
| Componente (web) | diálogo de desconexão com a contagem | AGE-09.5 |
| Manual documentado (sandbox) | publicar cada formato em cada rede com as contas de teste (Instagram pelos dois caminhos), conferir link e id; revogar o acesso e ver a retenção; TikTok com `SELF_ONLY` | AGE-07.*, 09.*, NF8 |

Cada teste cita o ID: `it('[AGE-10.3] resultado incerto sem verificação vira PUBLISH_UNCONFIRMED')`.

## Decisões e alternativas

- **Reserva condicional (`UPDATE … WHERE status = … RETURNING`) em vez de `SELECT … FOR UPDATE SKIP LOCKED`** da referência: com um scheduler só (trava do FND-12.3), não há disputa entre despachantes; a reserva condicional é atômica, roda no cliente do app com RLS e mantém o `crm_system` só de leitura. A disputa que importa (dois workers no mesmo destino) é resolvida pela segunda reserva, `QUEUED → PUBLISHING` com o mesmo `attempt` (ADR-020).
- **Novas tentativas no banco, não no `attempts` do BullMQ**: sobrevivem à perda do Redis e cada tentativa ganha `attempt` novo, que é a chave de idempotência.
- **Incerteza vira falha visível** quando a rede não deixa provar que o post não saiu (Facebook): duplicar expõe o cliente; uma falha com instrução custa um clique (decisão do requirements).
- **Preparação sem mudar o status**: o post continua editável até o despacho (60 s antes), e editar só descarta o que foi preparado.
- **Upload pelo servidor no TikTok (`FILE_UPLOAD`)** em vez de `PULL_FROM_URL`, que exige verificar o domínio do storage na TikTok; e no YouTube, que só aceita upload.
- **Gatilho para o agregado do post**: um ponto só garante AGE-01.5 com api, worker e scheduler escrevendo. Alternativa (calcular em cada service) foi descartada por ser fácil de esquecer num caminho.
- **Medição da mídia sem ffprobe** (ADR-021): ler cabeçalhos é suficiente para largura, altura e duração; ffprobe traria um binário de 80 MB à imagem e risco de parsing de arquivo hostil.
- **Sem dependências novas.**

## Changelog

| Data | Mudança |
| --- | --- |
| 09/12/2026 | Versão inicial. Schema novo: `posts`, `post_media`, `post_targets`, cinco enums e gatilho de agregação (registrados em `data-model.md`). Permissões `POSTS_VIEW`, `POSTS_EDIT`, `POSTS_PUBLISH`; limite `posts_write`; ADR-020 e ADR-021. Fecham as perguntas em aberto do requirements: cotas na tabela de regras e na Regra 13 (a reconferir na tarefa de cada rede); verificação de existência na tabela da Regra 7b. Mudanças em specs anteriores: `DELETE` de asset ganha `ASSET_IN_USE` e o `complete` passa a enfileirar a medição (spec 00); a spec 01 ganha a interface `AccountStatusListener`, chamada na transação de mudança de status da conta. Códigos novos além do requirements: `POST_VERSION_CONFLICT`, `POST_NOT_DELETABLE`, `ASSET_IN_USE`. |
| 09/12/2026 | Aprovado pelo dono; ADR-020 e ADR-021 aceitos. |
| 10/12/2026 | Tarefa 7: `jobId` do `verify` leva o prazo vencido (`verify-<id>-<attempt>-<lease>`), e o `IN_PROGRESS` reconsulta pelo dispatcher (prazo de 1 min), sem retry do BullMQ: um worker que cai no meio da verificação não deixa o destino preso; sem como consultar a rede depois do envio → `UNKNOWN`; a reserva trava os posts antes e limpa `next_attempt_at` antigo de destino `SCHEDULED`; a recuperação reativa job de publicação que falhou antes de reservar. |
| 10/12/2026 | Tarefa 8: o contrato dos publishers ganha `liveIssues` (regras vivas da conta, Regra 6.3). A reserva do envio zera `prepared_version`: daí em diante o estado é do envio e o descarte não o toca (um preparado de outra versão do post é ignorado e o envio faz o caminho completo). A edição, o cancelamento e o apagamento zeram `prepared_version` e `publish_state_enc` dos destinos que não saíram e enfileiram o descarte; por isso o passo 7 da Regra 5 lê `prepared_version IS NULL` com o cliente de sistema (que não lê `post_targets.post_id`) e confere a versão do post no tenant. Erro de autorização na preparação retém como a Regra 7.6. Reagendar (Regra 2.5) também descarta o preparado: o novo horário prepara de novo, perto dele. Destino com estado de um envio anterior (nova tentativa) não é preparado, para esse estado nunca ser descartado; e a preparação só muda o status do destino se o post seguir na versão do job. |
| 10/12/2026 | Tarefa 10 (Regra 10): o autor só recebe se ainda tiver acesso à sub-conta (o e-mail fala do cliente); o worker lê os destinos `FAILED` na hora e não manda nada se nenhum sobrou; com o Redis fora, o e-mail sai direto do worker (a fila também está no Redis). |
| 10/12/2026 | Tarefa 11 (Regra 12): o limitador por fila ganha valores (Instagram e Facebook 120, TikTok 60, YouTube 20 jobs por minuto), que o design não fixava. Os workers de publicação nascem parados e recebem concorrência e limitador do ambiente validado no bootstrap. O contador por conta só conta o job que vai reservar o destino (`QUEUED` nesta tentativa) e, com o Redis fora, deixa publicar (é proteção, não condição). |
| 11/12/2026 | Tarefa 12 (reconferência da documentação da Meta): limite diário do Instagram de 100 para **50** publicações em 24 h (`content_publishing_limit` informa 50; o guia ainda diz 100; vale o menor). O carrossel aceita até 20 itens na rede, mas o produto mantém 2 a 10 (AGE-07.1). Containers não podem ser apagados (vencem em 24 h): o Instagram não tem `discardPrepared`, e a publicação só reaproveita container com menos de 23 h. |
| 11/12/2026 | Tarefa 13 (reconferência da documentação da Meta): foto da Página do Facebook até **4 MB** (era 10 MB), conforme a referência de `/photos`; o texto da foto vai em `caption` (`message` está obsoleto); vídeo sobe por `graph-video.facebook.com`. Várias fotos: as não publicadas ficam no estado e são reaproveitadas numa nova tentativa. Sem `permalink_url`, o link é `https://www.facebook.com/{post_id}` (formato documentado). |
| 11/12/2026 | Tarefa 14 (reconferência do Content Posting API do TikTok): regras e limite por conta (6 `init` por minuto) mantidos. A publicação também consulta `creator_info` antes do `init` (o TikTok exige; dá o `creator_username` do link) e recusa com `PRIVACY_NOT_ALLOWED` se a privacidade saiu das opções da conta. Partes de 10 MB (abaixo de 5 MB sobe inteiro; a última leva o resto). Vídeo sem id público (`SELF_ONLY`, moderação) guarda o `publish_id` como `external_id` e fica sem link. `spam_risk_too_many_posts` é recusa definitiva (`DAILY_LIMIT_REACHED`); `reached_active_user_cap` (cota diária do app) é temporário. O cliente HTTP mantém, quando pedido, inteiros acima de 2^53 como texto (o id do vídeo vem como número). Depois do ponto sem volta, erro da consulta de status (acesso, recusa) é incerto e vai para a verificação, nunca para retenção ou recusa; pelo mesmo motivo, no Facebook a busca do link com o post já criado não propaga mais erro de acesso. |
| 11/12/2026 | Tarefa 15, aprovado pelo usuário: **sem upload antecipado no YouTube**. `videos.update` e `videos.delete` exigem `youtube.force-ssl` (ou `youtube`), e a conexão pede só `youtube.upload`; ampliar o escopo mostraria ao cliente "ver, editar e excluir permanentemente seus vídeos". O vídeo sobe no horário, já com a privacidade final; sem `prepare` nem `discardPrepared` no YouTube. O estado guarda a URL da sessão e uma impressão dos metadados e do arquivo; a nova tentativa consulta a sessão (completa → devolve o vídeo, mesmo que o post tenha sido editado depois: ele já saiu; incompleta com a mesma impressão → continua do `Range`; incompleta de outra versão ou vencida → sessão nova). Sessão que vence no meio do envio é reaberta uma vez na mesma tentativa (nada foi criado nela). O `Location` da sessão só é aceito em host `googleapis.com` (o token vai junto). Partes de 8 MB (múltiplas de 256 KB); `308 Resume Incomplete` é lido com `redirect: 'manual'` (o `fetch` recusa 308 com `redirect: 'error'`). Reconferência das regras: a descrição também não aceita `<` e `>`, e as tags somam até 500 caracteres (com aspas nas que têm espaço). 401 sem motivo do canal é temporário (como na spec 01); `uploadLimitExceeded` → `DAILY_LIMIT_REACHED`; vídeo `rejected`/`failed` na resposta do upload vira recusa com o motivo. |
| 11/12/2026 | Tarefa 17 (teste de caos), detalhes que o design não fixava: os processos sobem do build (`dist`) por `test/chaos/child.cjs`, que liga os logs (com `NODE_ENV=test` o pino fica mudo) com a mesma máscara de produção e troca o publisher pela "rede" de caos em `chaos.network_posts`. Os destinos são texto no Facebook e foto no Instagram, já preparados (a preparação dobraria os jobs nos limitadores e não é o assunto). O Redis reinicia **sem persistência** (pior que o AOF de produção). Resultado em 11/12/2026: 1.000 destinos, quedas do scheduler, de um worker e do Redis, 1.000 publicados uma vez, nenhum sem confirmação, varredura sem achados, ~9 min. A publicação passa a logar `publish_retrying` com o tipo do erro (antes só ia para a auditoria, o que escondeu um erro de configuração no primeiro ensaio). |
| 11/12/2026 | Tarefa 18, aprovado pelo usuário: o teto por fila de Instagram e Facebook sobe de 120 para **600 jobs por minuto** e os quatro tetos passam a vir do ambiente (`PUBLISH_QUEUE_RATE_<REDE>`). Com 120, os tetos somavam 320 por minuto e o pico de 500 destinos (AGE-NF4) não cabia no AGE-NF1; os limites reais das redes são por conta e continuam no contador por conta. O teste de carga (`pnpm test:load:publish`) usa a mistura 46% Instagram, 46% Facebook, 6% TikTok, 2% YouTube; a parte de 3 horas roda em **tempo comprimido** (cada hora em `LOAD_HOUR_MS`, padrão 6 min, 10× a taxa real) em vez de deslocar os relógios do banco e dos processos, que os prazos do BullMQ e do Redis não acompanhariam. |
| 21/12/2026 | Primeiro teste real no Instagram: o `media_publish` passou de 10 s, caiu em `TIMEOUT` e a verificação viu o container ainda `FINISHED` (`NOT_PUBLISHED`). A nova tentativa acharia o container já `PUBLISHED` e criaria outro, publicando duas vezes. Agora o `media_publish` espera até 60 s, e a tentativa que acha o container guardado em `PUBLISHED` devolve a mídia achada pela legenda e pelo horário (ou fica incerta, para a verificação), sem nunca criar outro container (AGE-10.2). |
