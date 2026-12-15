/** Contratos de relatórios e visão da agência (spec 07, seções 3.3 a 3.7). */
import type { Kpi } from '../metrics.js';
import { z } from '../zod.js';
import { EmailSchema } from './common.js';
import {
  type KpiValue,
  type MetricsRange,
  metricsPostsTableShape,
  withMetricsRangeRules,
} from './metrics.js';

// ---------------------------------------------------------------------------------------------
// Visão da agência (seção 3.3, REL-01)
// ---------------------------------------------------------------------------------------------

export const AGENCY_OVERVIEW_PRESETS = ['7', '30', '90'] as const;
export type AgencyOverviewPreset = (typeof AGENCY_OVERVIEW_PRESETS)[number];

/** `GET agency/overview?preset=30` (REL-01.2). */
export const AgencyOverviewQuery = z.strictObject({
  preset: z.enum(AGENCY_OVERVIEW_PRESETS).default('30'),
});
export type AgencyOverviewQueryInput = z.infer<typeof AgencyOverviewQuery>;

export const AGENCY_OVERVIEW_KPIS = [
  'posts',
  'reach',
  'engagement',
  'engagementRate',
] as const satisfies readonly Kpi[];
export type AgencyOverviewKpi = (typeof AGENCY_OVERVIEW_KPIS)[number];

export interface AgencyOverviewAlerts {
  /** Nenhum destino `SCHEDULED` com `run_at` nos próximos 7 dias (REL-01.3). */
  noScheduled: boolean;
  /** Contas `NEEDS_REAUTH`. */
  needsReauth: number;
  /** Alguma conta Instagram ou Facebook `ACTIVE` sem coleta bem-sucedida há mais de 26 h. */
  staleMetrics: boolean;
}

export interface AgencyOverviewItem {
  locationId: string;
  name: string;
  timezone: string;
  /** Mesma regra dos KPIs da página Estatísticas, sem filtro de contas (REL-01.2). */
  kpis: Pick<Record<Kpi, KpiValue>, AgencyOverviewKpi>;
  alerts: AgencyOverviewAlerts;
}

export interface AgencyOverviewResponse {
  /** Período no fuso padrão; cada sub-conta usa o próprio fuso. */
  range: MetricsRange;
  items: AgencyOverviewItem[];
}

// ---------------------------------------------------------------------------------------------
// Exportar CSV (seção 3.4, REL-02)
// ---------------------------------------------------------------------------------------------

/** Máximo de linhas do CSV; acima → 422 `EXPORT_TOO_LARGE` (REL-02.4). */
export const EXPORT_MAX_ROWS = 10_000;

/** `GET metrics/posts.csv`: os filtros e a ordenação da tabela de posts, sem paginação (REL-02.1). */
export const MetricsExportQuery = withMetricsRangeRules(z.strictObject(metricsPostsTableShape));
export type MetricsExportQueryInput = z.infer<typeof MetricsExportQuery>;

// ---------------------------------------------------------------------------------------------
// Relatório mensal (seções 3.5 e 3.6, REL-03 e REL-04)
// ---------------------------------------------------------------------------------------------

/** Meses anteriores ao corrente que podem ser pedidos (REL-03.1); a conferência é da api, no fuso da sub-conta. */
export const REPORT_MAX_MONTHS_BACK = 12;
/** E-mails de destino do envio mensal (REL-04.1). */
export const REPORT_MAX_RECIPIENTS = 5;

/** `AAAA-MM`, mês de 01 a 12. */
export const ReportMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { error: 'Use o formato AAAA-MM' });

/** `GET reports/monthly?month=AAAA-MM`. */
export const ReportMonthlyQuery = z.strictObject({ month: ReportMonth });
export type ReportMonthlyQueryInput = z.infer<typeof ReportMonthlyQuery>;

/** `POST reports/monthly/send` (REL-04.4). */
export const ReportSendBody = z.strictObject({ month: ReportMonth });
export type ReportSendInput = z.infer<typeof ReportSendBody>;

export interface ReportSendResponse {
  deliveryId: string;
}

/** `PUT report-settings` (REL-04.1): de 0 a 5 e-mails sem repetir; ligado, ao menos 1. */
export const ReportSettingsBody = z
  .strictObject({
    enabled: z.boolean(),
    recipients: z
      .array(EmailSchema)
      .max(REPORT_MAX_RECIPIENTS)
      .refine((emails) => new Set(emails).size === emails.length, { error: 'Há e-mails repetidos' }),
  })
  .refine((body) => !body.enabled || body.recipients.length >= 1, {
    error: 'Informe ao menos um e-mail para ligar o envio',
    path: ['recipients'],
  });
export type ReportSettingsInput = z.infer<typeof ReportSettingsBody>;

export const REPORT_DELIVERY_KINDS = ['AUTO', 'MANUAL'] as const;
export type ReportDeliveryKind = (typeof REPORT_DELIVERY_KINDS)[number];
export const REPORT_DELIVERY_STATUSES = ['PENDING', 'SENT', 'FAILED'] as const;
export type ReportDeliveryStatus = (typeof REPORT_DELIVERY_STATUSES)[number];

export interface ReportLastDelivery {
  /** `AAAA-MM`. */
  month: string;
  kind: ReportDeliveryKind;
  status: ReportDeliveryStatus;
  sentAt: string | null;
  failedAt: string | null;
}

export interface ReportSettingsResponse {
  enabled: boolean;
  recipients: string[];
  /** REL-04.5. */
  lastDelivery: ReportLastDelivery | null;
}
