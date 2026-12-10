import {
  POST_FAILURE_REASONS,
  POST_FORMATS,
  POST_HOLD_REASONS,
  POST_STATUSES,
  POST_TARGET_STATUSES,
  type PostFailureReason,
  type PostFormat,
  type PostHoldReason,
  type PostIssue,
  type PostStatus,
  type PostTargetStatus,
} from '../posts.js';
import { type SocialPlatform, SocialPlatformEnum } from '../social.js';
import { z } from '../zod.js';
import { paginationShape, UuidSchema } from './common.js';

export const PostFormatEnum = z.enum(POST_FORMATS);
export const PostStatusEnum = z.enum(POST_STATUSES);
export const PostTargetStatusEnum = z.enum(POST_TARGET_STATUSES);
export const PostFailureReasonEnum = z.enum(POST_FAILURE_REASONS);
export const PostHoldReasonEnum = z.enum(POST_HOLD_REASONS);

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
export const InstagramOptions = z.strictObject({});

export type FacebookOptionsInput = z.infer<typeof FacebookOptions>;
export type TikTokOptionsInput = z.infer<typeof TikTokOptions>;
export type YouTubeOptionsInput = z.infer<typeof YouTubeOptions>;

/** Schema de opções de cada rede: o service resolve a união pela plataforma da conta. */
export const POST_OPTIONS_SCHEMAS = {
  FACEBOOK: FacebookOptions,
  INSTAGRAM: InstagramOptions,
  TIKTOK: TikTokOptions,
  YOUTUBE: YouTubeOptions,
} as const satisfies Record<SocialPlatform, z.ZodType>;

export const TargetInput = z.strictObject({
  accountId: UuidSchema,
  format: PostFormatEnum,
  captionOverride: Caption.nullable().default(null),
  options: z.union([FacebookOptions, TikTokOptions, YouTubeOptions, InstagramOptions]).default({}),
});
export type TargetInputData = z.infer<typeof TargetInput>;

/**
 * Um horário (`at`, truncado ao minuto no servidor) ou publicar agora (`now: true`), nunca os dois.
 * Objeto único em vez de união: o erro aponta o campo (`at`), não o corpo inteiro.
 */
export const ScheduleInput = z
  .strictObject({
    at: z.iso.datetime({ offset: true }).optional(),
    now: z.literal(true).optional(),
  })
  .refine((v) => (v.at === undefined) !== (v.now === undefined), {
    error: 'Informe o horário ou escolha publicar agora',
    path: ['at'],
  });
export type ScheduleInputData = z.infer<typeof ScheduleInput>;

const hasNoRepeats = (values: readonly string[]) => new Set(values).size === values.length;
const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };

const MediaAssetIds = z.array(UuidSchema).max(10);
// Conta repetida não é recusada aqui: o service responde `DUPLICATE_TARGET` (AGE-01.2).
const Targets = z.array(TargetInput).min(1).max(25);

export const CreatePostBody = z.strictObject({
  caption: Caption.default(''),
  mediaAssetIds: MediaAssetIds.default([]),
  targets: Targets,
  schedule: ScheduleInput.optional(),
});
export type CreatePostInput = z.infer<typeof CreatePostBody>;

export const UpdatePostBody = z.strictObject({
  version: z.number().int().positive(),
  caption: Caption.optional(),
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
const statusList = z.preprocess(
  (value) => (typeof value === 'string' ? value.split(',') : value),
  z.array(PostStatusEnum).min(1).max(POST_STATUSES.length).refine(hasNoRepeats, NO_REPEATS_ERROR),
);

export const ListPostsQuery = z
  .strictObject({
    /** Datas no fuso da sub-conta, inclusivas (AGE-11.1). */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    status: statusList.optional(),
    accountId: UuidSchema.optional(),
    platform: SocialPlatformEnum.optional(),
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
}

export interface PostSummary {
  id: string;
  status: PostStatus;
  scheduledAt: string | null;
  /** Primeiros 140 caracteres da legenda. */
  captionPreview: string;
  thumbnailAssetId: string | null;
  targets: Pick<PostTargetView, 'id' | 'accountId' | 'platform' | 'status'>[];
  createdBy: { id: string; name: string };
  updatedAt: string;
}

export interface PostDetail extends Omit<PostSummary, 'targets' | 'captionPreview'> {
  version: number;
  caption: string;
  mediaAssetIds: string[];
  targets: PostTargetView[];
}

/** Detalhe do 422 `POST_VALIDATION_FAILED` (AGE-02.2). */
export interface PostValidationTargetIssues {
  accountId: string;
  targetId?: string;
  issues: PostIssue[];
}
