import {
  EmailSchema,
  REPORT_MAX_RECIPIENTS,
  type ReportLastDelivery,
  type ReportSendInput,
  type ReportSendResponse,
  type ReportSettingsInput,
  type ReportSettingsResponse,
} from '@crmsociais/shared';
import { get, post, put } from '@/lib/api';
import { downloadFile } from '@/lib/download';

export { REPORT_MAX_RECIPIENTS };
export { reportErrorMessage } from '@/features/metrics/report-errors';
export type ReportSettings = ReportSettingsResponse;
export type ReportDelivery = ReportLastDelivery;

const enc = encodeURIComponent;
const base = (locationId: string) => `/locations/${enc(locationId)}`;

/** Rotas do relatório mensal (spec 07, seções 3.5 e 3.6). */
export const reportsApi = {
  settings: (locationId: string, signal?: AbortSignal) =>
    get<ReportSettingsResponse>(`${base(locationId)}/report-settings`, undefined, signal),
  saveSettings: (locationId: string, body: ReportSettingsInput) =>
    put<ReportSettingsResponse>(`${base(locationId)}/report-settings`, body),
  sendNow: (locationId: string, month: string) =>
    post<ReportSendResponse>(`${base(locationId)}/reports/monthly/send`, {
      month,
    } satisfies ReportSendInput),
  /** REL-03.1: baixa o PDF do mês; devolve o nome do arquivo. */
  downloadMonthly: (locationId: string, month: string) =>
    downloadFile(`${base(locationId)}/reports/monthly`, { month }, `relatorio-${month}.pdf`),
};

export const reportsKeys = {
  settings: (locationId: string) => ['reports', locationId, 'settings'] as const,
};

export type RecipientsCheck = { ok: boolean; errors: { list?: string; items: (string | undefined)[] } };

/**
 * Confere os e-mails antes do PUT, campo a campo (REL-04.1): formato, repetição, 1 a 5 com o envio
 * ligado. Campos vazios são ignorados. A API valida de novo com o mesmo schema.
 */
export function validateRecipients(enabled: boolean, recipients: string[]): RecipientsCheck {
  const seen = new Set<string>();
  const items = recipients.map((raw) => {
    const value = raw.trim();
    if (!value) return undefined;
    const parsed = EmailSchema.safeParse(value);
    if (!parsed.success) return 'Digite um e-mail válido.';
    if (seen.has(parsed.data)) return 'Este e-mail já está na lista.';
    seen.add(parsed.data);
    return undefined;
  });
  const count = recipients.filter((email) => email.trim()).length;
  let list: string | undefined;
  if (count > REPORT_MAX_RECIPIENTS) list = `Informe no máximo ${REPORT_MAX_RECIPIENTS} e-mails.`;
  else if (enabled && count === 0) list = 'Informe ao menos um e-mail para ligar o envio.';
  const ok = !list && items.every((item) => !item);
  return { ok, errors: { list, items } };
}
