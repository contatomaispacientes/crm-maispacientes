import { collaboratorsOf, type PostDetail, type PostSummary, type PostThumbnail } from '@crmsociais/shared';
import type { Prisma } from '../../generated/prisma/client';
import { LABELS_SELECT, labelsOf, originOf } from '../labels/label-store';

const TARGET_ORDER = [
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.PostTargetOrderByWithRelationInput[];

const FIRST_MEDIA = {
  orderBy: { position: 'asc' },
  take: 1,
  select: { assetId: true, asset: { select: { kind: true, storageKey: true } } },
} satisfies Prisma.Post$mediaArgs;

export const POST_DETAIL_INCLUDE = {
  creator: { select: { id: true, name: true } },
  series: { select: { weekdays: true, untilOn: true, endedAt: true } },
  // "Da fila: <nome>" do detalhe (FIL-04.2).
  queue: { select: { id: true, name: true } },
  // Modo de aprovação da sub-conta, para a faixa do composer (APR-02.4).
  location: { select: { approvalMode: true } },
  // Categoria e tags (CAT-03.1).
  ...LABELS_SELECT,
  media: {
    orderBy: { position: 'asc' },
    select: { assetId: true, asset: { select: { kind: true, storageKey: true } } },
  },
  targets: {
    orderBy: TARGET_ORDER,
    include: {
      account: { select: { name: true } },
      comment: { select: { status: true, permalink: true, failureMessage: true } },
      // Convites de colaboração lidos depois da publicação (COL-03.2).
      collaborators: {
        orderBy: { username: 'asc' },
        select: { username: true, status: true, checkedAt: true },
      },
    },
  },
} satisfies Prisma.PostInclude;

export const POST_SUMMARY_INCLUDE = {
  creator: { select: { id: true, name: true } },
  media: FIRST_MEDIA,
  _count: { select: { media: true } },
  targets: {
    orderBy: TARGET_ORDER,
    select: { id: true, accountId: true, platform: true, status: true, permalink: true, options: true },
  },
  // Categoria e tags (CAT-04.1).
  ...LABELS_SELECT,
} satisfies Prisma.PostInclude;

type PostWithDetail = Prisma.PostGetPayload<{ include: typeof POST_DETAIL_INCLUDE }>;
type PostWithSummary = Prisma.PostGetPayload<{ include: typeof POST_SUMMARY_INCLUDE }>;
type MediaRow = { asset: { kind: string; storageKey: string } };

const CAPTION_PREVIEW = 140;
const iso = (value: Date | null) => value?.toISOString() ?? null;

/** Prévia da legenda em pontos de código (não corta emoji ao meio). */
export const captionPreview = (caption: string) => [...caption].slice(0, CAPTION_PREVIEW).join('');

/** Miniatura pela URL pública da mídia (CMP-01.5); documento não tem miniatura. */
export function thumbnailOf(media: MediaRow | undefined, mediaPublicUrl: string): PostThumbnail | null {
  if (!media || (media.asset.kind !== 'IMAGE' && media.asset.kind !== 'VIDEO')) return null;
  return { url: `${mediaPublicUrl.replace(/\/+$/, '')}/${media.asset.storageKey}`, kind: media.asset.kind };
}

/** AGE-11.2: cada destino com conta, formato, status, horário, motivo, link e tentativas. */
export function toPostDetail(post: PostWithDetail, mediaPublicUrl: string): PostDetail {
  return {
    id: post.id,
    status: post.status,
    scheduledAt: iso(post.scheduledAt),
    plannedAt: iso(post.plannedAt),
    thumbnailAssetId: post.media[0]?.assetId ?? null,
    thumbnail: thumbnailOf(post.media[0], mediaPublicUrl),
    mediaCount: post.media.length,
    createdBy: post.creator,
    updatedAt: post.updatedAt.toISOString(),
    version: post.version,
    caption: post.caption,
    firstComment: post.firstComment,
    mediaAssetIds: post.media.map((media) => media.assetId),
    seriesId: post.seriesId,
    queueId: post.queueId,
    queue: post.queue,
    series: post.series && {
      weekdays: post.series.weekdays,
      until: post.series.untilOn?.toISOString().slice(0, 10) ?? null,
      endedAt: iso(post.series.endedAt),
    },
    approvalStatus: post.approvalStatus,
    approvalMode: post.location.approvalMode,
    labels: labelsOf(post),
    origin: originOf(post),
    native: post.native,
    targets: post.targets.map((target) => ({
      id: target.id,
      accountId: target.accountId,
      platform: target.platform,
      accountName: target.account.name,
      format: target.format,
      captionOverride: target.captionOverride,
      firstCommentOverride: target.firstCommentOverride,
      options: target.options as Record<string, unknown>,
      status: target.status,
      runAt: iso(target.runAt),
      holdReason: target.holdReason,
      failureReason: target.failureReason,
      failureMessage: target.failureMessage,
      attempts: target.attempt,
      publishedAt: iso(target.publishedAt),
      permalink: target.permalink,
      comment: target.comment,
      collaborators: collaboratorsOf(target.options),
    })),
    collabInvites: post.targets.flatMap((target) =>
      target.collaborators.map((invite) => ({
        targetId: target.id,
        username: invite.username,
        status: invite.status,
        checkedAt: invite.checkedAt.toISOString(),
      })),
    ),
  };
}

/** AGE-11.1, CMP-01.5 */
export function toPostSummary(post: PostWithSummary, mediaPublicUrl: string): PostSummary {
  return {
    id: post.id,
    status: post.status,
    scheduledAt: iso(post.scheduledAt),
    plannedAt: iso(post.plannedAt),
    captionPreview: captionPreview(post.caption),
    thumbnailAssetId: post.media[0]?.assetId ?? null,
    thumbnail: thumbnailOf(post.media[0], mediaPublicUrl),
    mediaCount: post._count.media,
    targets: post.targets.map(({ options, ...target }) => ({
      ...target,
      collaborators: collaboratorsOf(options),
    })),
    createdBy: post.creator,
    updatedAt: post.updatedAt.toISOString(),
    seriesId: post.seriesId,
    queueId: post.queueId,
    approvalStatus: post.approvalStatus,
    labels: labelsOf(post),
    origin: originOf(post),
    native: post.native,
  };
}
