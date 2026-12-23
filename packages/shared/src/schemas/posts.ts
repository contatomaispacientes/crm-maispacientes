import { APPROVAL_FILTERS, type ApprovalMode, type ApprovalStatus } from '../approval.js';
import { COLLAB_FILTERS } from '../collab.js';
import {
  COLLAB_MAX,
  COLLAB_MESSAGES,
  type CollabInvite,
  INSTAGRAM_HANDLE_REGEX,
  normalizeInstagramHandle,
} from '../collab.js';
import {
  BULK_MAX_POSTS,
  type BulkFailureCode,
  POST_FAILURE_REASONS,
  POST_FORMATS,
  POST_HOLD_REASONS,
  POST_STATUSES,
  POST_TARGET_STATUSES,
  type PostFailureReason,
  type PostFormat,
  type PostHoldReason,
  type PostCommentStatus,
  type PostIssue,
  type PostStatus,
  type PostTargetStatus,
} from '../posts.js';
import { type PostOrigin, TAGS_PER_POST_MAX } from '../labels.js';
import { type SocialPlatform, SocialPlatformEnum } from '../social.js';
import { z } from '../zod.js';
import { paginationShape, UuidSchema } from './common.js';
import { createPostLabelsShape, labelFilterShape, type PostLabels } from './labels.js';

export const PostFormatEnum = z.enum(POST_FORMATS);
export const PostStatusEnum = z.enum(POST_STATUSES);
export const PostTargetStatusEnum = z.enum(POST_TARGET_STATUSES);
export const PostFailureReasonEnum = z.enum(POST_FAILURE_REASONS);
export const PostHoldReasonEnum = z.enum(POST_HOLD_REASONS);
/** Filtro de aprovação (APR-02.5): `PENDING` = interna ou do cliente. */
const ApprovalFilter = z.enum(APPROVAL_FILTERS);
/** "Em colaboração" (COL-04.2). */
const CollabFilter = z.enum(COLLAB_FILTERS);

/** O limite de cada rede é da validação (AGE-02); aqui só o teto do banco e o byte nulo. */
const Caption = z
  .string()
  .max(65_000)
  .refine((value) => !value.includes('\u0000'), { error: 'Contém um caractere inválido' });

// Opções por rede: objeto estrito por plataforma; a validação confere o que é obrigatório no formato.
export const FacebookOptions = z.strictObject({ link: z.url().max(2048).optional() });
export const TikTokOptions = z.strictObject({
  privacy: z
    .enum(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'])
    .optional(),
  allowComments: z.boolean().default(true),
  allowDuet: z.boolean().default(false),
  allowStitch: z.boolean().default(false),
  brandContent: z.boolean().default(false),
  brandOrganic: z.boolean().default(false),
});
export const YouTubeOptions = z.strictObject({
  title: z.string().max(100).optional(),
  privacy: z.enum(['PUBLIC', 'UNLISTED', 'PRIVATE']).optional(),
  madeForKids: z.boolean().optional(),
  tags: z.array(z.string().max(100)).max(30).optional(),
});
/** `@` do Instagram (COL-01.2): tira o `@` inicial, põe em minúsculas e valida o nome. */
export const InstagramHandle = z
  .string()
  .max(64)
  .transform(normalizeInstagramHandle)
  .pipe(z.string().regex(INSTAGRAM_HANDLE_REGEX, { error: COLLAB_MESSAGES.HANDLE_INVALID }));

/** Até 3 colaboradores, sem repetição (COL-01.2). A conta e o formato são de `collaboratorIssues`. */
export const InstagramCollaborators = z
  .array(InstagramHandle)
  .max(COLLAB_MAX, { error: COLLAB_MESSAGES.TOO_MANY })
  .refine((values) => new Set(values).size === values.length, { error: COLLAB_MESSAGES.REPEATED });

export const InstagramOptions = z.strictObject({
  /** Colaboradores do post (spec 16, COL-01.6): entram na versão do post como qualquer opção. */
  collaborators: InstagramCollaborators.default([]),
});

export type FacebookOptionsInput = z.infer<typeof FacebookOptions>;
export type TikTokOptionsInput = z.infer<typeof TikTokOptions>;
export type YouTubeOptionsInput = z.infer<typeof YouTubeOptions>;
export type InstagramOptionsInput = z.infer<typeof InstagramOptions>;

/** Schema de opções de cada rede: o service resolve a união pela plataforma da conta. */
export const POST_OPTIONS_SCHEMAS = {
  FACEBOOK: FacebookOptions,
  INSTAGRAM: InstagramOptions,
  TIKTOK: TikTokOptions,
  YOUTUBE: YouTubeOptions,
} as const satisfies Record<SocialPlatform, z.ZodType>;

/** Termo de busca na legenda (CMP-03.2): de 3 a 100 caracteres, sem byte nulo. */
export const SearchTerm = z
  .string()
  .trim()
  .min(3)
  .max(100)
  .refine((value) => !value.includes('\u0000'), { error: 'Contém um caractere inválido' });

/** Primeiro comentário: o teto do banco; o limite de cada rede é da validação (CMP-11.2). */
export const FirstComment = z
  .string()
  .max(8_000)
  .refine((value) => !value.includes('\u0000'), { error: 'Contém um caractere inválido' });

/**
 * A união das opções recusada por causa dos colaboradores traz a mensagem deles (COL-01.2), não a
 * genérica "Entrada inválida". Sem erro de colaborador, a mensagem padrão.
 */
function collabUnionMessage(issue: { code?: string; errors?: unknown }): string | undefined {
  if (issue.code !== 'invalid_union' || !Array.isArray(issue.errors)) return undefined;
  const nested = (issue.errors as { path?: PropertyKey[]; message?: string }[][]).flat();
  return nested.find((problem) => problem.path?.[0] === 'collaborators')?.message;
}

export const TargetInput = z.strictObject({
  accountId: UuidSchema,
  format: PostFormatEnum,
  captionOverride: Caption.nullable().default(null),
  options: z
    .union([FacebookOptions, TikTokOptions, YouTubeOptions, InstagramOptions], { error: collabUnionMessage })
    .default({}),
  /** Comentário próprio do destino; `null` usa o comentário-base (CMP-11.1). */
  firstCommentOverride: FirstComment.nullable().default(null),
});
export type TargetInputData = z.infer<typeof TargetInput>;

const hasNoRepeats = (values: readonly unknown[]) => new Set(values).size === values.length;
const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };

/**
 * Repetição semanal (LOP-02.1, seção 3.4): dias ISO (1 = segunda … 7 = domingo), de 1 a 7, sem
 * repetir, e o último dia local (`YYYY-MM-DD`) ou `null` (sem fim). A relação com o primeiro
 * horário (dia incluído, até 365 dias) é conferida no service com `repeatRuleProblem`.
 */
export const RepeatRule = z.strictObject({
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).refine(hasNoRepeats, NO_REPEATS_ERROR),
  until: z.iso.date().nullable().default(null),
});
export type RepeatRuleInput = z.infer<typeof RepeatRule>;

/**
 * Um horário (`at`, truncado ao minuto no servidor) ou publicar agora (`now: true`), nunca os dois.
 * Objeto único em vez de união: o erro aponta o campo (`at`), não o corpo inteiro. `repeat` cria
 * uma série (LOP-02.1) e não vale com `now` (LOP-02.5).
 */
export const ScheduleInput = z
  .strictObject({
    at: z.iso.datetime({ offset: true }).optional(),
    now: z.literal(true).optional(),
    repeat: RepeatRule.optional(),
  })
  .refine((v) => (v.at === undefined) !== (v.now === undefined), {
    error: 'Informe o horário ou escolha publicar agora',
    path: ['at'],
  })
  .refine((v) => v.repeat === undefined || v.now === undefined, {
    error: 'Não dá para repetir um post publicado agora',
    path: ['repeat'],
  });
export type ScheduleInputData = z.infer<typeof ScheduleInput>;

const MediaAssetIds = z.array(UuidSchema).max(10);
// Conta repetida não é recusada aqui: o service responde `DUPLICATE_TARGET` (AGE-01.2).
const Targets = z.array(TargetInput).min(1).max(25);

/** Dia e hora pretendidos do rascunho, sem a validação de horário (CMP-08.1, CMP-08.2). */
const PlannedAt = z.iso.datetime({ offset: true }).nullable();

export const CreatePostBody = z.strictObject({
  caption: Caption.default(''),
  firstComment: FirstComment.nullable().default(null),
  plannedAt: PlannedAt.default(null),
  mediaAssetIds: MediaAssetIds.default([]),
  targets: Targets,
  schedule: ScheduleInput.optional(),
  /** Categoria e tags do post novo (CAT-03.1); fora da versão e da aprovação (CAT-03.2). */
  ...createPostLabelsShape,
});
export type CreatePostInput = z.infer<typeof CreatePostBody>;

export const UpdatePostBody = z.strictObject({
  version: z.number().int().positive(),
  caption: Caption.optional(),
  firstComment: FirstComment.nullable().optional(),
  plannedAt: PlannedAt.optional(),
  mediaAssetIds: MediaAssetIds.optional(),
  /** Lista completa: entra, sai, muda. */
  targets: Targets.optional(),
});
export type UpdatePostInput = z.infer<typeof UpdatePostBody>;

export const ScheduleBody = ScheduleInput;
export type ScheduleBodyInput = ScheduleInputData;

export const ResolveOverdueBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('PUBLISH_NOW') }),
  z.strictObject({ action: z.literal('RESCHEDULE'), at: z.iso.datetime({ offset: true }) }),
  z.strictObject({ action: z.literal('CANCEL') }),
]);
export type ResolveOverdueInput = z.infer<typeof ResolveOverdueBody>;

/** Intervalo máximo da listagem, em dias (AGE-11.1). */
export const POSTS_LIST_MAX_DAYS = 93;
const DAY_MS = 86_400_000;

/** Na query string, `status` chega como texto único, lista separada por vírgula ou repetido. */
const splitCsv = (value: unknown) => (typeof value === 'string' ? value.split(',') : value);
const statusList = z.preprocess(
  splitCsv,
  z.array(PostStatusEnum).min(1).max(POST_STATUSES.length).refine(hasNoRepeats, NO_REPEATS_ERROR),
);
/** Filtro por contas (CMP-03.1): lista separada por vírgula ou repetida, até 25. */
const accountIdList = z.preprocess(
  splitCsv,
  z.array(UuidSchema).min(1).max(25).refine(hasNoRepeats, NO_REPEATS_ERROR),
);

export const ListPostsQuery = z
  .strictObject({
    /** Datas no fuso da sub-conta, inclusivas (AGE-11.1). */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    status: statusList.optional(),
    accountIds: accountIdList.optional(),
    platform: SocialPlatformEnum.optional(),
    /** Busca na legenda e nos ajustes, sem acento nem maiúsculas (CMP-03.2). */
    q: SearchTerm.optional(),
    approval: ApprovalFilter.optional(),
    /** Em colaboração: algum destino com colaboradores (COL-04.2). */
    collab: CollabFilter.optional(),
    /** Categoria, tags e origem (CAT-04.2). */
    ...labelFilterShape,
    ...paginationShape,
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    error: 'A data inicial precisa ser anterior ou igual à final',
    path: ['to'],
  })
  .refine((q) => !q.from || !q.to || (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS < POSTS_LIST_MAX_DAYS, {
    error: `O intervalo pode ter no máximo ${POSTS_LIST_MAX_DAYS} dias`,
    path: ['to'],
  });
export type ListPostsQueryInput = z.infer<typeof ListPostsQuery>;

export interface PostTargetView {
  id: string;
  accountId: string;
  platform: SocialPlatform;
  accountName: string;
  format: PostFormat;
  captionOverride: string | null;
  options: Record<string, unknown>;
  status: PostTargetStatus;
  runAt: string | null;
  holdReason: PostHoldReason | null;
  failureReason: PostFailureReason | null;
  /** pt-BR, nunca o texto cru da rede (AGE-08.3). */
  failureMessage: string | null;
  attempts: number;
  publishedAt: string | null;
  permalink: string | null;
  firstCommentOverride: string | null;
  /** Primeiro comentário depois da publicação (CMP-11.4, CMP-11.6); `null` sem comentário. */
  comment: { status: PostCommentStatus; permalink: string | null; failureMessage: string | null } | null;
  /**
   * Colaboradores do destino Instagram (spec 16), lidos de `options.collaborators`; `[]` sem collab.
   * Opcional até o servidor preencher (tarefa 3 da spec 16).
   */
  collaborators?: string[];
}

/** Primeira mídia do post, para a miniatura da Lista e do calendário (CMP-01.5). */
export interface PostThumbnail {
  url: string;
  kind: 'IMAGE' | 'VIDEO';
}

export interface PostSummary {
  id: string;
  status: PostStatus;
  scheduledAt: string | null;
  /** Dia pretendido do rascunho (CMP-08.1). */
  plannedAt: string | null;
  /** Primeiros 140 caracteres da legenda. */
  captionPreview: string;
  thumbnailAssetId: string | null;
  thumbnail: PostThumbnail | null;
  mediaCount: number;
  /** `permalink`: link do post na rede ("Ver na rede" do nativo, HIS-02.9); o servidor sempre preenche. */
  targets: (Pick<PostTargetView, 'id' | 'accountId' | 'platform' | 'status'> &
    Partial<Pick<PostTargetView, 'permalink' | 'collaborators'>>)[];
  createdBy: { id: string; name: string };
  updatedAt: string;
  /** Série de repetição do post (LOP-02.6); `null` fora de série. */
  seriesId: string | null;
  /** Fila evergreen que criou o post (FIL-04.2); `null` fora de fila. */
  queueId: string | null;
  /** Status de aprovação do post inteiro (APR-02.5). */
  approvalStatus: ApprovalStatus;
  /** Categoria e tags (CAT-04.1). Opcional até o servidor preencher (tarefa 3 da spec 12). */
  labels?: PostLabels;
  /** Origem deduzida (CAT-03.6). Opcional até o servidor preencher (tarefa 3 da spec 12). */
  origin?: PostOrigin;
  /**
   * Post importado da rede (spec 15, HIS-02.9): somente leitura, com o selo "Publicado na rede".
   * Opcional no tipo para os dados de teste da web; o servidor sempre preenche.
   */
  native?: boolean;
}

/** Regra da série vista de uma ocorrência (seção 3.4). */
export interface PostSeriesInfo {
  /** ISO 1 (segunda) a 7 (domingo). */
  weekdays: number[];
  /** Último dia local `YYYY-MM-DD`; `null` = sem fim. */
  until: string | null;
  /** Quando a série foi encerrada; `null` = ativa. */
  endedAt: string | null;
}

export interface PostDetail extends Omit<PostSummary, 'targets' | 'captionPreview'> {
  version: number;
  caption: string;
  firstComment: string | null;
  mediaAssetIds: string[];
  targets: PostTargetView[];
  series: PostSeriesInfo | null;
  /** Fila que criou o post, para o "Da fila: <nome>" do detalhe (FIL-04.2); `null` fora de fila. */
  queue: { id: string; name: string } | null;
  /** Modo de aprovação da sub-conta, para a faixa do composer (APR-02.4). */
  approvalMode: ApprovalMode;
  /**
   * Convites de colaboração lidos depois da publicação (COL-03.2), por destino Instagram.
   * Opcional até o servidor preencher (tarefa 3 da spec 16).
   */
  collabInvites?: CollabInvite[];
}

/** Detalhe do 422 `POST_VALIDATION_FAILED` (AGE-02.2). */
export interface PostValidationTargetIssues {
  accountId: string;
  targetId?: string;
  issues: PostIssue[];
}

// ---------------------------------------------------------------------------------------------
// Composer e calendário (design da spec 03)
// ---------------------------------------------------------------------------------------------

/** Intervalo máximo do calendário, em dias (6 semanas da visão Mês). */
export const CALENDAR_MAX_DAYS = 42;
/** Teto de itens de uma consulta do calendário; acima disso, `truncated`. */
export const CALENDAR_MAX_ITEMS = 2_000;

export const CalendarQuery = z
  .strictObject({
    /** Datas no fuso da sub-conta, inclusivas. */
    from: z.iso.date(),
    to: z.iso.date(),
    status: statusList.optional(),
    accountIds: accountIdList.optional(),
    platform: SocialPlatformEnum.optional(),
    q: SearchTerm.optional(),
    approval: ApprovalFilter.optional(),
    /** Em colaboração: algum destino com colaboradores (COL-04.2). */
    collab: CollabFilter.optional(),
    /** Categoria, tags e origem (CAT-04.2). */
    ...labelFilterShape,
  })
  .refine((q) => q.from <= q.to, {
    error: 'A data inicial precisa ser anterior ou igual à final',
    path: ['to'],
  })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS < CALENDAR_MAX_DAYS, {
    error: `O intervalo pode ter no máximo ${CALENDAR_MAX_DAYS} dias`,
    path: ['to'],
  });
export type CalendarQueryInput = z.infer<typeof CalendarQuery>;

export interface CalendarItem {
  id: string;
  status: PostStatus;
  /** `coalesce(scheduledAt, plannedAt)`. */
  at: string;
  /** Rascunho no dia pretendido, ainda sem horário agendado. */
  isPlanned: boolean;
  /** Primeiros 140 caracteres da legenda. */
  captionPreview: string;
  thumbnail: PostThumbnail | null;
  mediaCount: number;
  targets: Array<
    Pick<PostTargetView, 'id' | 'accountId' | 'platform' | 'status' | 'holdReason' | 'failureReason'> &
      /** Link do post na rede ("Ver na rede" do nativo, HIS-02.9); o servidor sempre preenche. */
      Partial<Pick<PostTargetView, 'permalink' | 'collaborators'>>
  >;
  /** Algum destino a menos de `POST_CONFLICT_WINDOW_MIN` de outro da mesma conta (CMP-02.5). */
  conflict: boolean;
  /** Algum destino em `SCHEDULED`/`ON_HOLD` e nenhum em `QUEUED`/`PUBLISHING`/`RETRYING`. */
  reschedulable: boolean;
  /** Série de repetição do post (LOP-02.6), para o ícone do cartão. */
  seriesId: string | null;
  /** Fila evergreen do post (FIL-04.2), para o ícone do cartão; ausente = fora de fila. */
  queueId?: string | null;
  /** Selo de aprovação do cartão (APR-02.5). */
  approvalStatus: ApprovalStatus;
  /** Categoria (cor do cartão) e tags (CAT-04.1). Opcional até o servidor preencher (tarefa 3 da spec 12). */
  labels?: PostLabels;
  /** Origem deduzida (CAT-03.6). Opcional até o servidor preencher (tarefa 3 da spec 12). */
  origin?: PostOrigin;
  /**
   * Post importado da rede (spec 15, HIS-02.9): somente leitura, com o selo "Publicado na rede".
   * Opcional no tipo para os dados de teste da web; o servidor sempre preenche.
   */
  native?: boolean;
}

export interface CalendarResponse {
  timezone: string;
  /** Até `CALENDAR_MAX_ITEMS`, em ordem de `at`. */
  items: CalendarItem[];
  truncated: boolean;
  /** Posts por dia local, com os mesmos filtros e sem o teto (CMP-02.4). */
  days: Array<{ date: string; count: number }>;
}

export const ConflictsQuery = z.strictObject({
  at: z.iso.datetime({ offset: true }),
  accountIds: accountIdList,
  excludePostId: UuidSchema.optional(),
});
export type ConflictsQueryInput = z.infer<typeof ConflictsQuery>;

export interface PostConflict {
  postId: string;
  accountId: string;
  at: string;
  captionPreview: string;
}

/** Ids da seleção "todos os que atendem aos filtros" (CMP-10.1): até `BULK_MAX_POSTS + 1`. */
export interface PostIdsResponse {
  ids: string[];
  total: number;
}

/** O teto de 500 é do service, com `BULK_TOO_LARGE` (CMP-10.5); o zod só barra abuso. */
const BulkPostIds = z
  .array(UuidSchema)
  .min(1)
  .max(BULK_MAX_POSTS * 10);

export const BulkBody = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('SHIFT'),
    postIds: BulkPostIds,
    amount: z
      .number()
      .int()
      .min(-365)
      .max(365)
      .refine((value) => value !== 0, { error: 'Informe quanto adiar' }),
    unit: z.enum(['DAYS', 'HOURS', 'MINUTES']),
  }),
  z.strictObject({ action: z.literal('CANCEL'), postIds: BulkPostIds }),
  z.strictObject({ action: z.literal('DELETE'), postIds: BulkPostIds }),
  /** "Definir categoria" (CAT-03.5): `null` = "Sem categoria". */
  z.strictObject({
    action: z.literal('SET_CATEGORY'),
    postIds: BulkPostIds,
    categoryId: UuidSchema.nullable(),
  }),
  /** "Adicionar tags" (CAT-03.5): junta às que o post já tem. */
  z.strictObject({
    action: z.literal('ADD_TAGS'),
    postIds: BulkPostIds,
    tagIds: z.array(UuidSchema).min(1).max(TAGS_PER_POST_MAX).refine(hasNoRepeats, NO_REPEATS_ERROR),
  }),
]);
export type BulkBodyInput = z.infer<typeof BulkBody>;

export interface BulkResult {
  total: number;
  succeeded: number;
  failed: Array<{ postId: string; captionPreview: string; code: BulkFailureCode; message: string }>;
}
