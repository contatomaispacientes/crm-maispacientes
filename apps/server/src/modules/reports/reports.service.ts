import { readFile } from 'node:fs/promises';
import {
  CATEGORY_COLOR_HEX,
  deltaPct,
  type MetricsBreakdownResponse,
  type MetricsOverviewResponse,
} from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { GoalsProgressService, progressOf } from '../goals/goals-progress.service';
import { MetricsService } from '../metrics/metrics.service';
import { validationError } from '../posts/posts.errors';
import {
  type MonthlyReportData,
  type ReportCategoryRow,
  REPORT_KPIS,
  type ReportKpi,
  type ReportKpiValue,
  renderMonthlyReport,
} from './monthly-report.pdf';
import { addMonths, isReportableMonth, lastDayOf, monthRange } from './report-month';

export interface MonthlyReport {
  pdf: Buffer;
  fileName: string;
  data: MonthlyReportData;
}

/** `Clínica São José` → `clinica-sao-jose` (nome do arquivo). */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'sub-conta';
}

/**
 * Relatório mensal (spec 07, seção 3.5): os números vêm do `MetricsService`, a mesma fonte da página
 * Estatísticas (REL-03.2), sem filtro de contas. Roda no contexto do tenant (requisição ou job).
 */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);
  private logo: Promise<Buffer | null> | undefined;

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly metrics: MetricsService,
    private readonly goals: GoalsProgressService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** REL-03.1–03.3: PDF do mês (`AAAA-MM`); mês fora da janela → 400 `VALIDATION_ERROR`. */
  async build(locationId: string, month: string, now = new Date()): Promise<MonthlyReport> {
    const data = await this.monthData(locationId, month, now);
    const pdf = await renderMonthlyReport(data);
    return { pdf, fileName: `relatorio-${slugOf(data.locationName)}-${month}.pdf`, data };
  }

  async monthData(locationId: string, month: string, now = new Date()): Promise<MonthlyReportData> {
    const location = await this.prisma.db.location.findFirstOrThrow({
      where: { id: locationId },
      select: { name: true, timezone: true, agency: { select: { name: true } } },
    });
    if (!isReportableMonth(month, now, location.timezone)) {
      throw validationError('Escolha o mês corrente ou um dos 12 anteriores', [
        { path: 'month', message: 'Mês fora do período do relatório' },
      ]);
    }
    const range = monthRange(month, now, location.timezone);
    const previousMonth = addMonths(month, -1);
    const previousRange = { from: `${previousMonth}-01`, to: lastDayOf(previousMonth) };

    const current = await this.metrics.overview(locationId, range);
    const previous = await this.metrics.overview(locationId, previousRange);
    const daily = await this.metrics.daily(locationId, range);
    const top = await this.metrics.posts(locationId, {
      ...range,
      sort: 'engagement',
      order: 'desc',
      page: 1,
      pageSize: 5,
    });
    const byCategory = await this.metrics.breakdown(locationId, { ...range, dimension: 'CATEGORY' });
    // MTA-02.3: as metas de hoje (sem histórico) contra os KPIs do mesmo overview do PDF.
    const goals = progressOf(month, now, location.timezone, await this.goals.goalsOf(locationId), current);

    return {
      agencyName: location.agency.name,
      logo: await this.loadLogo(),
      locationName: location.name,
      timezone: location.timezone,
      month,
      generatedAt: now,
      kpis: compareKpis(current, previous),
      dailyReach: daily.days.map((day) => ({ date: day.date, reach: day.accountReach })),
      dailyViews: daily.days.map((day) => ({ date: day.date, views: day.accountViews })),
      topPosts: top.items.map((item) => ({
        publishedAt: item.publishedAt,
        platform: item.platform,
        captionExcerpt: item.captionExcerpt,
        origin: item.origin ?? 'COMPOSER',
        reach: item.reach,
        engagement: item.engagement,
      })),
      categories: categoryRows(byCategory),
      goals: goals.goals.map((goal) => ({
        metric: goal.metric,
        target: goal.target,
        current: goal.current,
        achieved: goal.status === 'ACHIEVED',
      })),
    };
  }

  /** Logo da agência (decisão 2): lido uma vez; ausente ou ilegível → nome em texto. */
  private loadLogo(): Promise<Buffer | null> {
    const path = this.env.REPORT_LOGO_PATH;
    if (!path) return Promise.resolve(null);
    this.logo ??= readFile(path).catch((error: NodeJS.ErrnoException) => {
      this.logger.warn({ msg: 'report_logo_unreadable', code: error.code ?? 'UNKNOWN' });
      return null;
    });
    return this.logo;
  }
}

/**
 * KPIs do mês com a variação contra o mês anterior inteiro (REL-03.1). O valor é o mesmo da página
 * Estatísticas para o mês; a comparação é com o mês de calendário anterior, não com os N dias antes.
 */
function compareKpis(
  current: MetricsOverviewResponse,
  previous: MetricsOverviewResponse,
): Record<ReportKpi, ReportKpiValue> {
  return Object.fromEntries(
    REPORT_KPIS.map((kpi): [ReportKpi, ReportKpiValue] => {
      const value = current.kpis[kpi].value;
      return [kpi, { value, deltaPct: deltaPct(value, previous.kpis[kpi].value) }];
    }),
  ) as Record<ReportKpi, ReportKpiValue>;
}

/** Categorias do PDF no mês que tem alguma (CAT-05.5). */
export const REPORT_CATEGORIES_MAX = 10;

/**
 * CAT-05.5: até 10 categorias na ordem da taxa (a do breakdown) e "Sem categoria" por último;
 * vazio quando nenhum post publicado do mês tem categoria.
 */
function categoryRows(breakdown: MetricsBreakdownResponse): ReportCategoryRow[] {
  const named = breakdown.groups.filter((group) => group.key !== null);
  if (named.length === 0) return [];
  const none = breakdown.groups.find((group) => group.key === null);
  return [...named.slice(0, REPORT_CATEGORIES_MAX), ...(none ? [none] : [])].map((group) => ({
    label: group.label,
    color: group.color ? CATEGORY_COLOR_HEX[group.color] : null,
    posts: group.totals.posts,
    engagement: group.totals.engagement,
    engagementRate: group.totals.engagementRate,
  }));
}
