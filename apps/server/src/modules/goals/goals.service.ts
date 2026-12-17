import {
  ALERT_DEFAULTS,
  type AlertSettings,
  GOAL_METRICS,
  type GoalsInput,
  type GoalsResponse,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';

const ALERT_SELECT = {
  noPostsEnabled: true,
  noPostsDays: true,
  engagementDropEnabled: true,
  engagementDropPct: true,
  goalsBehindEnabled: true,
} as const;

/**
 * Metas do mês e ajustes dos alertas (MTA-01.1, MTA-01.3, MTA-03.5). Sem linha gravada, nenhuma
 * meta e os alertas padrão.
 */
@Injectable()
export class GoalsService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  get(locationId: string): Promise<GoalsResponse> {
    return this.prisma.tenantTransaction((tx) => this.read(tx, locationId));
  }

  /** Substitui as metas inteiras e grava os alertas numa transação, com auditoria antes/depois. */
  update(locationId: string, body: GoalsInput): Promise<GoalsResponse> {
    const { userId } = tenantContext.get();
    return this.prisma.tenantTransaction(async (tx) => {
      // Dois PUT ao mesmo tempo: sem a trava, os dois apagam e inserem as mesmas metas (e criam a linha
      // dos alertas) e um deles quebra no único (P2002 → 500). Com ela, o segundo espera e substitui.
      await tx.$queryRaw`SELECT id FROM locations WHERE id = ${locationId}::uuid FOR UPDATE`;
      const before = await this.read(tx, locationId);
      await tx.locationGoal.deleteMany({ where: { locationId } });
      if (body.goals.length > 0) {
        await tx.locationGoal.createMany({
          data: body.goals.map((goal) => ({
            locationId,
            metric: goal.metric,
            target: goal.target,
            updatedBy: userId!,
          })),
        });
      }
      const alerts = { ...body.alerts, updatedBy: userId! };
      await tx.locationAlertSettings.upsert({
        where: { locationId },
        create: { locationId, ...alerts },
        update: alerts,
      });
      const after = await this.read(tx, locationId);
      await this.audit.record(
        {
          action: 'goals.updated',
          entity: 'location_goals',
          entityId: locationId,
          data: {
            before: { goals: before.goals, alerts: before.alerts },
            after: { goals: after.goals, alerts: after.alerts },
          },
        },
        tx,
      );
      return after;
    });
  }

  private async read(tx: TenantTx, locationId: string): Promise<GoalsResponse> {
    const rows = await tx.locationGoal.findMany({
      where: { locationId },
      select: { metric: true, target: true, updatedAt: true, updater: { select: { name: true } } },
    });
    const settings = await tx.locationAlertSettings.findUnique({
      where: { locationId },
      select: { ...ALERT_SELECT, updatedAt: true, updater: { select: { name: true } } },
    });
    const byMetric = new Map(rows.map((row) => [row.metric, row.target.toNumber()]));
    const alerts: AlertSettings = settings
      ? {
          noPostsEnabled: settings.noPostsEnabled,
          noPostsDays: settings.noPostsDays,
          engagementDropEnabled: settings.engagementDropEnabled,
          engagementDropPct: settings.engagementDropPct,
          goalsBehindEnabled: settings.goalsBehindEnabled,
        }
      : { ...ALERT_DEFAULTS };
    // A última mudança: o PUT grava as duas tabelas juntas, mas uma meta removida some com a data.
    const latest = [...rows, ...(settings ? [settings] : [])].reduce<{
      updatedAt: Date;
      updater: { name: string };
    } | null>((last, row) => (last === null || row.updatedAt > last.updatedAt ? row : last), null);
    return {
      goals: GOAL_METRICS.filter((metric) => byMetric.has(metric)).map((metric) => ({
        metric,
        target: byMetric.get(metric)!,
      })),
      alerts,
      updatedAt: latest?.updatedAt.toISOString() ?? null,
      updatedBy: latest?.updater.name ?? null,
    };
  }
}
