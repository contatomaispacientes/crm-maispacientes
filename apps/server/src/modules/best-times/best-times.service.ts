import {
  BEST_TIME_HORIZON_DAYS,
  BEST_TIME_LEAD_MINUTES,
  BEST_TIME_MIN_POSTS,
  BEST_TIME_WINDOW_DAYS,
  type BestTimeGridValue,
  type BestTimeSample,
  type BestTimesResponse,
  bestTimeGrid,
  DEFAULT_BEST_TIMES,
  engagementBaseOf,
  engagementOf,
  engagementRateOf,
  pickBestSlots,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { Prisma, type SocialPlatform } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { socialAccountNotFound } from '../posts/posts.errors';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

interface SampleRow {
  account_id: string;
  published_at: Date;
  /** ISO 1–7 e 0–23 no fuso da sub-conta, calculados no banco. */
  weekday: number;
  hour: number;
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
}

const uuidList = (ids: readonly string[]) => Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));

/**
 * Melhor horário (spec 06, seção 3.3). Lê sob RLS os destinos publicados com alcance das contas
 * pedidas e as horas já ocupadas; a nota e a escolha são as funções puras do shared.
 */
@Injectable()
export class BestTimesService {
  constructor(private readonly prisma: AppPrismaService) {}

  /** LOP-01.1–01.4 */
  suggest(locationId: string, accountIds: readonly string[], now = new Date()): Promise<BestTimesResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const { timezone } = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      const accounts = await tx.socialAccount.findMany({
        where: { locationId, id: { in: [...accountIds] } },
        select: { id: true, platform: true },
      });
      // LOP-05.2: conta de outra sub-conta ou inexistente não existe aqui.
      if (accounts.length !== accountIds.length) throw socialAccountNotFound();
      const platformOf = new Map<string, SocialPlatform>(accounts.map((a) => [a.id, a.platform]));

      const since = new Date(now.getTime() - BEST_TIME_WINDOW_DAYS * DAY_MS);
      const rows = await tx.$queryRaw<SampleRow[]>`
        SELECT t.account_id::text AS account_id, t.published_at,
               extract(isodow FROM t.published_at AT TIME ZONE ${timezone})::int AS weekday,
               extract(hour FROM t.published_at AT TIME ZONE ${timezone})::int AS hour,
               m.reach, m.views, m.likes, m.comments, m.shares, m.saves
        FROM post_targets t
        JOIN posts p ON p.id = t.post_id AND p.location_id = t.location_id
        JOIN post_metrics m ON m.target_id = t.id AND m.location_id = t.location_id
        WHERE t.location_id = ${locationId}::uuid
          AND t.account_id IN (${uuidList(accountIds)})
          AND t.status = 'PUBLISHED'
          AND t.published_at >= ${since.toISOString()}::timestamptz
          AND (m.reach > 0 OR m.views > 0)
          AND p.deleted_at IS NULL
          AND NOT p.is_series_template`;

      const samples = new Map<string, BestTimeSample[]>(accountIds.map((id) => [id, []]));
      for (const row of rows) {
        const rate = engagementRateOf(engagementOf(row), engagementBaseOf(row.reach, row.views)) ?? 0;
        samples.get(row.account_id)?.push({
          weekday: row.weekday,
          hour: row.hour,
          rate,
          publishedAt: row.published_at,
        });
      }

      const grids: BestTimeGridValue[] = [];
      const bases: BestTimesResponse['accounts'] = [];
      for (const accountId of accountIds) {
        const own = samples.get(accountId) ?? [];
        // LOP-01.2: pouco histórico (ou rede sem coleta) usa o padrão da rede.
        const history = own.length >= BEST_TIME_MIN_POSTS;
        grids.push(history ? bestTimeGrid(own, now) : DEFAULT_BEST_TIMES[platformOf.get(accountId)!]);
        bases.push({ accountId, source: history ? 'HISTORY' : 'DEFAULT', postCount: own.length });
      }

      // Horas ocupadas: agendado ou publicado de uma das contas nos próximos 7 dias (LOP-01.3).
      const from = new Date(now.getTime() + BEST_TIME_LEAD_MINUTES * 60_000);
      const busyStart = new Date(now.getTime() - HOUR_MS);
      const busyEnd = new Date(from.getTime() + BEST_TIME_HORIZON_DAYS * DAY_MS + HOUR_MS);
      const busyRows = await tx.postTarget.findMany({
        where: {
          locationId,
          accountId: { in: [...accountIds] },
          status: { not: 'CANCELED' },
          post: { deletedAt: null, isSeriesTemplate: false },
          OR: [
            { runAt: { gte: busyStart, lte: busyEnd } },
            { publishedAt: { gte: busyStart, lte: busyEnd } },
          ],
        },
        select: { runAt: true, publishedAt: true },
      });
      const busy = busyRows.flatMap((t) => [t.runAt, t.publishedAt].filter((d): d is Date => d !== null));

      const slots = pickBestSlots(grids, busy, from, timezone);
      return { slots: slots.map((at) => ({ at: at.toISOString() })), accounts: bases };
    });
  }
}
