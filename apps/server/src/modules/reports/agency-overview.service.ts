import {
  addDays,
  type AgencyOverviewItem,
  type AgencyOverviewQueryInput,
  type AgencyOverviewResponse,
  DEFAULT_TIMEZONE,
  type LocationRole,
  localDate,
  type MetricsRange,
  PERMISSIONS,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { runInTenant } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { MetricsService } from '../metrics/metrics.service';

const DAY_MS = 86_400_000;
/** Sub-contas consultadas ao mesmo tempo (spec 07, seção 3.3). */
const CONCURRENCY = 4;
/** Janela do alerta "Sem posts agendados" (REL-01.3). */
const SCHEDULED_HORIZON_DAYS = 7;

/** Papéis de sub-conta que veem as estatísticas (REL-05.1): os de `METRICS_VIEW`. */
const METRICS_ROLES = [...PERMISSIONS.METRICS_VIEW.roles] as LocationRole[];

/** Últimos `days` dias terminando hoje, como o preset da página Estatísticas (`presetRange`). */
function presetRangeOf(days: number, today: string): MetricsRange {
  const from = addDays(today, -(days - 1));
  return { from, to: today, previousFrom: addDays(from, -days), previousTo: addDays(from, -1) };
}

/** `fn` sobre cada item, no máximo `limit` de cada vez, mantendo a ordem. */
async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

/**
 * Visão da agência (REL-01, spec 07 seção 3.3): para cada sub-conta ativa que o usuário alcança, os
 * KPIs de `MetricsService.overview` (a mesma regra da página Estatísticas, REL-01.2) e os alertas,
 * cada uma no seu próprio contexto de tenant (RLS da sub-conta).
 */
@Injectable()
export class AgencyOverviewService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly metrics: MetricsService,
  ) {}

  /** REL-01.1, REL-01.2, REL-01.3, REL-05.1 */
  async overview(auth: AccessTokenPayload, query: AgencyOverviewQueryInput): Promise<AgencyOverviewResponse> {
    const days = Number(query.preset);
    const now = Date.now();
    // RLS de agência (o contexto da requisição já tem a agência); MEMBER só as suas com METRICS_VIEW.
    const locations = await this.prisma.db.location.findMany({
      where: {
        agencyId: auth.agencyId,
        status: 'ACTIVE',
        ...(auth.agencyRole === 'MEMBER' && {
          members: { some: { userId: auth.sub, role: { in: METRICS_ROLES } } },
        }),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, timezone: true },
    });

    const items = await mapLimited(locations, CONCURRENCY, (location) =>
      runInTenant({ agencyId: auth.agencyId, locationId: location.id, userId: auth.sub }, () =>
        this.itemOf(location, days, now),
      ),
    );
    return { range: presetRangeOf(days, localDate(now, DEFAULT_TIMEZONE)), items };
  }

  private async itemOf(
    location: { id: string; name: string; timezone: string },
    days: number,
    now: number,
  ): Promise<AgencyOverviewItem> {
    const range = presetRangeOf(days, localDate(now, location.timezone));
    const overview = await this.metrics.overview(location.id, { from: range.from, to: range.to });
    const { scheduled, needsReauth } = await this.prisma.tenantTransaction(async (tx) => {
      const scheduledCount = await tx.postTarget.count({
        where: {
          locationId: location.id,
          status: 'SCHEDULED',
          runAt: { gte: new Date(now), lt: new Date(now + SCHEDULED_HORIZON_DAYS * DAY_MS) },
          post: { deletedAt: null, isSeriesTemplate: false },
        },
      });
      const reauthCount = await tx.socialAccount.count({
        where: { locationId: location.id, status: 'NEEDS_REAUTH' },
      });
      return { scheduled: scheduledCount, needsReauth: reauthCount };
    });
    const { posts, reach, engagement, engagementRate } = overview.kpis;
    return {
      locationId: location.id,
      name: location.name,
      timezone: location.timezone,
      kpis: { posts, reach, engagement, engagementRate },
      alerts: {
        noScheduled: scheduled === 0,
        needsReauth,
        // Regra de frescor da spec 04 (MET-03.2, MTY-03.4): conta ativa de qualquer das quatro redes sem coleta há mais de 26 h.
        staleMetrics: overview.freshness.accounts.some((account) => account.alert === 'STALE'),
      },
    };
  }
}
