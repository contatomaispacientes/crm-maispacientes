/** Contratos do loop inteligente (spec 06): melhor horário, séries e importação CSV. */
import { IMPORT_COLUMNS, IMPORT_MAX_ROWS, type ImportColumn } from '../csv.js';
import type { PostFormat } from '../posts.js';
import { z } from '../zod.js';
import { UuidSchema, safeText } from './common.js';

const hasNoRepeats = (values: readonly string[]) => new Set(values).size === values.length;
const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };
const splitCsv = (value: unknown) => (typeof value === 'string' ? value.split(',') : value);
const NO_NULL_BYTE = { error: 'Contém um caractere inválido' };
const rawText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\u0000'), NO_NULL_BYTE);

// ---------------------------------------------------------------------------------------------
// Melhor horário (seção 3.3)
// ---------------------------------------------------------------------------------------------

/** `GET best-times?accountIds=<uuid,…>`: de 1 a 25 contas, sem repetir (LOP-01.3). */
export const BestTimesQuery = z.strictObject({
  accountIds: z.preprocess(
    splitCsv,
    z.array(UuidSchema).min(1).max(25).refine(hasNoRepeats, NO_REPEATS_ERROR),
  ),
});
export type BestTimesQueryInput = z.infer<typeof BestTimesQuery>;

export const BEST_TIME_SOURCES = ['HISTORY', 'DEFAULT'] as const;
export type BestTimeSource = (typeof BEST_TIME_SOURCES)[number];

export interface BestTimesResponse {
  /** Até 3 horas cheias, em ordem cronológica (LOP-01.3). */
  slots: { at: string }[];
  /** Base da sugestão por conta (LOP-01.4): `postCount` = posts com alcance na janela. */
  accounts: { accountId: string; source: BestTimeSource; postCount: number }[];
}

// ---------------------------------------------------------------------------------------------
// Séries (seção 3.4)
// ---------------------------------------------------------------------------------------------

/** `PUT series/:seriesId`: "esta e as próximas" a partir da ocorrência (LOP-03.2). */
export const SeriesUpdateBody = z.strictObject({ fromPostId: UuidSchema });
export type SeriesUpdateInput = z.infer<typeof SeriesUpdateBody>;

/** `POST series/:seriesId/end`: encerra a partir da ocorrência (LOP-03.3). */
export const SeriesEndBody = z.strictObject({ fromPostId: UuidSchema });
export type SeriesEndInput = z.infer<typeof SeriesEndBody>;

// ---------------------------------------------------------------------------------------------
// Importação CSV (seção 3.5)
// ---------------------------------------------------------------------------------------------

export const IMPORT_MODES = ['DRAFTS', 'SCHEDULE_READY'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];
export const ImportModeEnum = z.enum(IMPORT_MODES);

/** Linha crua do arquivo, cada campo com teto; a validação de conteúdo é da api (LOP-04.2). */
export const ImportRow = z.strictObject({
  line: z.number().int().min(2).max(1_000_000),
  date: rawText(40),
  time: rawText(40),
  accounts: rawText(2_000),
  caption: rawText(65_000),
  firstComment: rawText(8_000).default(''),
  format: rawText(40).default(''),
  /** Nome de uma categoria ativa (CAT-03.4); vazio = sem categoria. */
  category: rawText(200).default(''),
  /** Tags separadas por `|`, criadas no commit se não existirem (CAT-03.4). */
  tags: rawText(2_000).default(''),
});
export type ImportRowInput = z.infer<typeof ImportRow>;

/** Cada linha do arquivo aparece uma vez: o resultado e o post são casados pela linha (LOP-04.2). */
const ImportRows = z
  .array(ImportRow)
  .min(1)
  .max(IMPORT_MAX_ROWS)
  .superRefine((rows, ctx) => {
    const seen = new Set<number>();
    for (const [index, row] of rows.entries()) {
      if (seen.has(row.line)) {
        ctx.addIssue({ code: 'custom', path: [index, 'line'], message: `Linha ${row.line} repetida` });
      }
      seen.add(row.line);
    }
  });

export const ImportPreviewBody = z.strictObject({ rows: ImportRows });
export type ImportPreviewInput = z.infer<typeof ImportPreviewBody>;

export const ImportCommitBody = z.strictObject({
  fileName: safeText(1, 200),
  mode: ImportModeEnum.default('DRAFTS'),
  rows: ImportRows,
});
export type ImportCommitInput = z.infer<typeof ImportCommitBody>;

export const ImportColumnEnum = z.enum(IMPORT_COLUMNS);

export interface ImportRowError {
  field: ImportColumn;
  /** pt-BR. */
  message: string;
}

export interface ImportPreviewRow {
  line: number;
  ok: boolean;
  errors: ImportRowError[];
  /** Instante UTC da data e hora no fuso da sub-conta; `null` se inválidas. */
  at: string | null;
  /** Contas encontradas. */
  accountIds: string[];
  /** `null` = vazio (padrão de cada rede) ou inválido. */
  format: PostFormat | null;
}

export interface ImportPreviewResponse {
  rows: ImportPreviewRow[];
}

export interface ImportCommitResponse {
  importId: string;
  created: number;
  scheduled: number;
  drafts: number;
}

/** Item de "Importações recentes" (LOP-04.5). */
export interface ImportSummary {
  id: string;
  fileName: string;
  mode: ImportMode;
  rowCount: number;
  createdCount: number;
  scheduledCount: number;
  createdBy: { id: string; name: string };
  createdAt: string;
  undoneAt: string | null;
}

/** `GET imports`: as 20 mais recentes (LOP-04.5). */
export interface ImportListResponse {
  items: ImportSummary[];
}

/** Quantas recentes a lista mostra (LOP-04.5). */
export const IMPORTS_LIST_LIMIT = 20;

export interface ImportUndoResponse {
  /** Posts apagados. */
  removed: number;
  /** Posts que ficaram por já terem saído (LOP-04.6). */
  kept: number;
}
