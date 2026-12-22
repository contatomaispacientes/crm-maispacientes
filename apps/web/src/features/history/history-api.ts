import {
  HISTORY_ERROR_MESSAGES,
  HISTORY_IMPORT_ACTIVE_STATUSES,
  type HistoryErrorCode,
  type HistoryImportBatchResult,
  type HistoryImportList,
  type HistoryImportView,
  type StartHistoryImportInput,
} from '@crmsociais/shared';
import { get, post } from '@/lib/api';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { ApiError } from '@/lib/http';

const enc = encodeURIComponent;
const base = (locationId: string) => `/locations/${enc(locationId)}`;

/** Rotas da importação do histórico das redes (spec 15, seção 4.2). */
export const historyApi = {
  /** Uma conta (HIS-01.1): 202 com a importação, 409 `HISTORY_IMPORT_RUNNING` ou `ACCOUNT_NOT_ACTIVE`. */
  start: (locationId: string, accountId: string, input: StartHistoryImportInput) =>
    post<HistoryImportView>(`${base(locationId)}/social-accounts/${enc(accountId)}/history-imports`, input),
  /** Todas as contas `ACTIVE` da sub-conta (HIS-01.2). */
  startAll: (locationId: string, input: StartHistoryImportInput) =>
    post<HistoryImportBatchResult>(`${base(locationId)}/history-imports`, input),
  /** Todas as sub-contas ativas da agência, só OWNER e ADMIN (HIS-01.2). */
  startAgency: (input: StartHistoryImportInput) =>
    post<HistoryImportBatchResult>('/agency/history-imports', input),
  /** A última importação de cada conta (HIS-01.5). */
  list: (locationId: string, signal?: AbortSignal) =>
    get<HistoryImportList>(`${base(locationId)}/history-imports`, undefined, signal),
  /** Para antes da próxima página; o que já entrou fica (HIS-01.6). */
  cancel: (locationId: string, importId: string) =>
    post<void>(`${base(locationId)}/history-imports/${enc(importId)}/cancel`),
};

export const historyKeys = {
  list: (locationId: string) => ['history-imports', locationId] as const,
};

export const isHistoryImportActive = (item: Pick<HistoryImportView, 'status'>) =>
  HISTORY_IMPORT_ACTIVE_STATUSES.includes(item.status);

const isHistoryCode = (code: string): code is HistoryErrorCode => code in HISTORY_ERROR_MESSAGES;

/** Texto pt-BR dos erros da importação (409 e 429 inclusive); o resto como nas ações da agência. */
export function historyErrorMessage(error: unknown): string {
  if (error instanceof ApiError && isHistoryCode(error.code)) return HISTORY_ERROR_MESSAGES[error.code];
  return agencyErrorMessage(error);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Resumo de "Importar todas" (HIS-01.2). */
export function batchSummary({ started, skipped }: HistoryImportBatchResult): string {
  const startedText = plural(started, 'importação iniciada', 'importações iniciadas');
  if (skipped === 0) return `${startedText}.`;
  return `${startedText}, ${plural(skipped, 'pulada', 'puladas')} (já em andamento).`;
}
