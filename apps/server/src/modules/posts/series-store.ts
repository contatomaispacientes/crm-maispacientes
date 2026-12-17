import { localDate, minuteOfDayOf, type RepeatRuleInput } from '@crmsociais/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { TenantTx } from '../../prisma/app-prisma.service';

/**
 * Cópias de conteúdo entre posts da série (spec 06, seção 3.4): o post-modelo oculto guarda
 * legenda, comentário, mídia e destinos; as ocorrências nascem dele. Sempre dentro da transação de
 * quem chama, sob RLS.
 */

/** Coluna `date` do Postgres a partir de `YYYY-MM-DD` (meia-noite UTC, como o Prisma grava). */
export const dateValue = (date: string) => new Date(`${date}T00:00:00.000Z`);
/** `YYYY-MM-DD` de uma coluna `date` lida pelo Prisma. */
export const dateText = (value: Date) => value.toISOString().slice(0, 10);

/** O conteúdo que passa de um post a outro (LOP-03.2): sem horários nem estados. */
export interface PostContent {
  caption: string;
  firstComment: string | null;
  searchText: string;
  /** Categoria e tags (CAT-03.3): marcação, copiada junto com o conteúdo. */
  categoryId: string | null;
  tagIds: string[];
  media: { assetId: string; position: number }[];
  targets: {
    accountId: string;
    platform: Prisma.PostTargetUncheckedCreateInput['platform'];
    format: Prisma.PostTargetUncheckedCreateInput['format'];
    captionOverride: string | null;
    firstCommentOverride: string | null;
    options: Prisma.JsonValue;
  }[];
}

/** Conteúdo de um post: os destinos cancelados ficam de fora (não fazem parte do que se repete). */
export async function readContent(tx: TenantTx, locationId: string, postId: string): Promise<PostContent> {
  const { tagLinks, ...post } = await tx.post.findFirstOrThrow({
    where: { id: postId, locationId },
    select: {
      caption: true,
      firstComment: true,
      searchText: true,
      categoryId: true,
      tagLinks: { select: { tagId: true } },
      media: { orderBy: { position: 'asc' }, select: { assetId: true, position: true } },
      targets: {
        where: { status: { not: 'CANCELED' } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          accountId: true,
          platform: true,
          format: true,
          captionOverride: true,
          firstCommentOverride: true,
          options: true,
        },
      },
    },
  });
  return { ...post, tagIds: tagLinks.map((link) => link.tagId) };
}

/** Mídia, tags e destinos (todos `DRAFT`, sem horário) do conteúdo no post. */
async function writeParts(tx: TenantTx, locationId: string, postId: string, content: PostContent) {
  if (content.tagIds.length > 0) {
    await tx.postTagLink.createMany({
      data: content.tagIds.map((tagId) => ({ postId, locationId, tagId })),
    });
  }
  if (content.media.length > 0) {
    await tx.postMedia.createMany({
      data: content.media.map((m) => ({ postId, locationId, assetId: m.assetId, position: m.position })),
    });
  }
  if (content.targets.length > 0) {
    await tx.postTarget.createMany({
      data: content.targets.map((t) => ({
        postId,
        locationId,
        accountId: t.accountId,
        platform: t.platform,
        format: t.format,
        captionOverride: t.captionOverride,
        firstCommentOverride: t.firstCommentOverride,
        options: (t.options ?? {}) as Prisma.InputJsonValue,
        status: 'DRAFT' as const,
        runAt: null,
      })),
    });
  }
}

/** Cria um post com o conteúdo e os campos de série, fila e autor dados; devolve o id. */
export async function createFromContent(
  tx: TenantTx,
  locationId: string,
  content: PostContent,
  data: {
    createdBy: string;
    isSeriesTemplate?: boolean;
    seriesId?: string;
    seriesOccurrence?: Date;
    plannedAt?: Date;
    /** Horário de fila (spec 11): a fila, o item e o instante do horário. */
    queue?: { queueId: string; queueItemId: string; slotAt: Date };
  },
): Promise<string> {
  const post = await tx.post.create({
    data: {
      locationId,
      caption: content.caption,
      firstComment: content.firstComment,
      searchText: content.searchText,
      categoryId: content.categoryId,
      createdBy: data.createdBy,
      isSeriesTemplate: data.isSeriesTemplate ?? false,
      seriesId: data.seriesId ?? null,
      seriesOccurrence: data.seriesOccurrence ?? null,
      plannedAt: data.plannedAt ?? null,
      ...(data.queue && {
        queueId: data.queue.queueId,
        queueItemId: data.queue.queueItemId,
        queueSlotAt: data.queue.slotAt,
      }),
    },
    select: { id: true },
  });
  await writeParts(tx, locationId, post.id, content);
  return post.id;
}

/** Troca todo o conteúdo do post-modelo pelo de outro post (LOP-03.2), marcação inclusive (CAT-03.3). */
export async function replaceTemplateContent(
  tx: TenantTx,
  locationId: string,
  templatePostId: string,
  content: PostContent,
  userId: string | undefined,
): Promise<void> {
  await tx.postMedia.deleteMany({ where: { postId: templatePostId, locationId } });
  await tx.postTarget.deleteMany({ where: { postId: templatePostId, locationId } });
  await tx.postTagLink.deleteMany({ where: { postId: templatePostId, locationId } });
  await tx.post.update({
    where: { id: templatePostId },
    data: {
      caption: content.caption,
      firstComment: content.firstComment,
      searchText: content.searchText,
      // "Esta e as próximas" leva também a categoria e as tags (CAT-03.3).
      categoryId: content.categoryId,
      version: { increment: 1 },
      ...(userId && { updatedBy: userId }),
    },
  });
  await writeParts(tx, locationId, templatePostId, content);
}

/**
 * LOP-02.1 (seção 3.4, "Criar"): com o post já agendado em `at`, cria o post-modelo oculto, a
 * série no fuso da sub-conta e marca o post como a primeira ocorrência.
 */
export async function createSeries(
  tx: TenantTx,
  input: {
    locationId: string;
    postId: string;
    at: Date;
    rule: RepeatRuleInput;
    timeZone: string;
    userId: string;
  },
): Promise<string> {
  const { locationId, postId, at, rule, timeZone, userId } = input;
  const content = await readContent(tx, locationId, postId);
  const templatePostId = await createFromContent(tx, locationId, content, {
    createdBy: userId,
    isSeriesTemplate: true,
  });
  const startsOn = dateValue(localDate(at, timeZone));
  const series = await tx.postSeries.create({
    data: {
      locationId,
      templatePostId,
      weekdays: [...rule.weekdays].sort((a, b) => a - b),
      minuteOfDay: minuteOfDayOf(at, timeZone),
      startsOn,
      untilOn: rule.until ? dateValue(rule.until) : null,
      materializedUntil: startsOn,
      createdBy: userId,
    },
    select: { id: true },
  });
  await tx.post.update({ where: { id: postId }, data: { seriesId: series.id, seriesOccurrence: at } });
  return series.id;
}
