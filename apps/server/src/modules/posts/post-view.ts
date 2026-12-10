import type { PostDetail, PostSummary } from '@crmsociais/shared';
import type { Prisma } from '../../generated/prisma/client';

const TARGET_ORDER = [
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.PostTargetOrderByWithRelationInput[];

export const POST_DETAIL_INCLUDE = {
  creator: { select: { id: true, name: true } },
  media: { orderBy: { position: 'asc' }, select: { assetId: true } },
  targets: { orderBy: TARGET_ORDER, include: { account: { select: { name: true } } } },
} satisfies Prisma.PostInclude;

export const POST_SUMMARY_INCLUDE = {
  creator: { select: { id: true, name: true } },
  media: { orderBy: { position: 'asc' }, take: 1, select: { assetId: true } },
  targets: {
    orderBy: TARGET_ORDER,
    select: { id: true, accountId: true, platform: true, status: true },
  },
} satisfies Prisma.PostInclude;

type PostWithDetail = Prisma.PostGetPayload<{ include: typeof POST_DETAIL_INCLUDE }>;
type PostWithSummary = Prisma.PostGetPayload<{ include: typeof POST_SUMMARY_INCLUDE }>;

const CAPTION_PREVIEW = 140;
const iso = (value: Date | null) => value?.toISOString() ?? null;

/** AGE-11.2: cada destino com conta, formato, status, horário, motivo, link e tentativas. */
export function toPostDetail(post: PostWithDetail): PostDetail {
  return {
    id: post.id,
    status: post.status,
    scheduledAt: iso(post.scheduledAt),
    thumbnailAssetId: post.media[0]?.assetId ?? null,
    createdBy: post.creator,
    updatedAt: post.updatedAt.toISOString(),
    version: post.version,
    caption: post.caption,
    mediaAssetIds: post.media.map((media) => media.assetId),
    targets: post.targets.map((target) => ({
      id: target.id,
      accountId: target.accountId,
      platform: target.platform,
      accountName: target.account.name,
      format: target.format,
      captionOverride: target.captionOverride,
      options: target.options as Record<string, unknown>,
      status: target.status,
      runAt: iso(target.runAt),
      holdReason: target.holdReason,
      failureReason: target.failureReason,
      failureMessage: target.failureMessage,
      attempts: target.attempt,
      publishedAt: iso(target.publishedAt),
      permalink: target.permalink,
    })),
  };
}

/** AGE-11.1 */
export function toPostSummary(post: PostWithSummary): PostSummary {
  return {
    id: post.id,
    status: post.status,
    scheduledAt: iso(post.scheduledAt),
    captionPreview: [...post.caption].slice(0, CAPTION_PREVIEW).join(''),
    thumbnailAssetId: post.media[0]?.assetId ?? null,
    targets: post.targets,
    createdBy: post.creator,
    updatedAt: post.updatedAt.toISOString(),
  };
}
