/** Contratos da importação do histórico das redes (spec 15, seção 4.2). */
import { HISTORY_IMPORT_MONTHS, HISTORY_IMPORT_MONTHS_DEFAULT, HISTORY_IMPORT_STATUSES } from '../history.js';
import { z } from '../zod.js';
import { UuidSchema } from './common.js';

export const HistoryImportStatusEnum = z.enum(HISTORY_IMPORT_STATUSES);

const MONTHS_ERROR = { error: `Escolha ${HISTORY_IMPORT_MONTHS.join(', ')} meses` };

/** `POST social-accounts/:accountId/history-imports` e "Importar todas" (HIS-01.1, HIS-01.2). */
export const StartHistoryImportBody = z.strictObject({
  months: z
    .number()
    .int()
    .refine((value) => (HISTORY_IMPORT_MONTHS as readonly number[]).includes(value), MONTHS_ERROR)
    .default(HISTORY_IMPORT_MONTHS_DEFAULT),
});
export type StartHistoryImportInput = z.infer<typeof StartHistoryImportBody>;

const Count = z.number().int().min(0);
const Instant = z.iso.datetime({ offset: true });

/** Uma importação, como a tela mostra (HIS-01.5). Datas em ISO; `since` é dia (`YYYY-MM-DD`). */
export const HistoryImportView = z.strictObject({
  id: UuidSchema,
  accountId: UuidSchema,
  status: HistoryImportStatusEnum,
  since: z.iso.date(),
  auto: z.boolean(),
  postsFound: Count,
  postsImported: Count,
  postsSkipped: Count,
  daysImported: Count,
  /** pt-BR, de `HISTORY_IMPORT_FAILURE_MESSAGES`; só em `PARTIAL`, `FAILED` ou `CANCELED`. */
  failureMessage: z.string().nullable(),
  createdAt: Instant,
  startedAt: Instant.nullable(),
  finishedAt: Instant.nullable(),
});
export type HistoryImportView = z.infer<typeof HistoryImportView>;

/** `GET history-imports`: a última importação de cada conta (seção 4.2). */
export const HistoryImportList = z.strictObject({ items: z.array(HistoryImportView) });
export type HistoryImportList = z.infer<typeof HistoryImportList>;

/** "Importar todas" da sub-conta ou da agência: iniciadas e puladas por já ter uma em andamento (HIS-01.2). */
export const HistoryImportBatchResult = z.strictObject({ started: Count, skipped: Count });
export type HistoryImportBatchResult = z.infer<typeof HistoryImportBatchResult>;
