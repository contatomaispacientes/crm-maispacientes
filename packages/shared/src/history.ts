/** Importação do histórico das redes (spec 15, modo entrega): situações, períodos, erros e motivos pt-BR. */

/** Situação de uma importação (enum `history_import_status`, HIS-01.5). */
export const HISTORY_IMPORT_STATUSES = [
  'QUEUED',
  'RUNNING',
  'DONE',
  'PARTIAL',
  'FAILED',
  'CANCELED',
] as const;
export type HistoryImportStatus = (typeof HISTORY_IMPORT_STATUSES)[number];

export const HISTORY_IMPORT_STATUS_LABELS: Readonly<Record<HistoryImportStatus, string>> = Object.freeze({
  QUEUED: 'Na fila',
  RUNNING: 'Importando',
  DONE: 'Concluída',
  PARTIAL: 'Concluída em parte',
  FAILED: 'Falhou',
  CANCELED: 'Cancelada',
});

/** Em andamento: só uma por conta (HIS-01.4); a tela consulta a cada 5 s (HIS-01.5). */
export const HISTORY_IMPORT_ACTIVE_STATUSES: readonly HistoryImportStatus[] = Object.freeze([
  'QUEUED',
  'RUNNING',
]);

/** Concluídas: liberam a detecção diária de novos posts nativos (HIS-04.2). */
export const HISTORY_IMPORT_FINISHED_STATUSES: readonly HistoryImportStatus[] = Object.freeze([
  'DONE',
  'PARTIAL',
]);

/** Períodos de posts, em meses (decisão 1); o padrão vale também na importação automática (HIS-01.3). */
export const HISTORY_IMPORT_MONTHS = [3, 6, 12, 24] as const;
export type HistoryImportMonths = (typeof HISTORY_IMPORT_MONTHS)[number];
export const HISTORY_IMPORT_MONTHS_DEFAULT: HistoryImportMonths = 12;

/** Dias do histórico diário da conta (HIS-03.4). */
export const HISTORY_DAYS = 90;
/** Novos posts nativos por conta e dia na detecção diária (HIS-04.1). */
export const HISTORY_DAILY_DETECT_LIMIT = 50;
/** Intervalo da consulta do andamento na tela (HIS-01.5). */
export const HISTORY_IMPORT_POLL_MS = 5_000;

// ---------------------------------------------------------------------------------------------
// Motivos de PARTIAL e FAILED (HIS-01.5, seção 2)
// ---------------------------------------------------------------------------------------------

export const HISTORY_IMPORT_FAILURES = [
  'PERMISSION_MISSING',
  'NEEDS_REAUTH',
  'PLATFORM_UNAVAILABLE',
  'ACCOUNT_UNAVAILABLE',
  'CANCELED',
] as const;
export type HistoryImportFailure = (typeof HISTORY_IMPORT_FAILURES)[number];

/** Texto gravado em `history_imports.failure_message` e mostrado na tela; nunca o texto cru da rede. */
export const HISTORY_IMPORT_FAILURE_MESSAGES: Readonly<Record<HistoryImportFailure, string>> = Object.freeze({
  PERMISSION_MISSING:
    'A conta não deu permissão para ler os posts ou as estatísticas. Reconecte e aceite todas as permissões.',
  NEEDS_REAUTH: 'A conexão com a rede expirou. Reconecte a conta e importe de novo.',
  PLATFORM_UNAVAILABLE:
    'A rede ficou indisponível depois de 5 tentativas. Tente importar de novo mais tarde.',
  ACCOUNT_UNAVAILABLE: 'A conta foi desconectada durante a importação. Reconecte e importe de novo.',
  CANCELED: 'Importação cancelada. O que já tinha sido importado ficou.',
});

// ---------------------------------------------------------------------------------------------
// Textos da tela (seção 4.5, HIS-02.8, HIS-02.9)
// ---------------------------------------------------------------------------------------------

export const HISTORY_IMPORT_DIALOG_NOTE = 'Os posts entram como somente leitura; as métricas são as de hoje';
export const NATIVE_POST_REMOVE_CONFIRM =
  'O post continua na rede; ele só deixa de aparecer aqui e nas estatísticas';
export const NATIVE_POSTS_METRICS_NOTE = 'Inclui posts publicados fora da plataforma (importados)';

// ---------------------------------------------------------------------------------------------
// Erros de domínio (seção 4.2)
// ---------------------------------------------------------------------------------------------

export const HISTORY_ERROR_CODES = Object.freeze([
  'HISTORY_IMPORT_RUNNING',
  'HISTORY_IMPORT_NOT_FOUND',
  'POST_NATIVE_READ_ONLY',
  'ACCOUNT_NOT_ACTIVE',
] as const);
export type HistoryErrorCode = (typeof HISTORY_ERROR_CODES)[number];

/** Status HTTP de cada erro (seção 4.2). */
export const HISTORY_ERROR_STATUS: Readonly<Record<HistoryErrorCode, 404 | 409>> = Object.freeze({
  HISTORY_IMPORT_RUNNING: 409,
  HISTORY_IMPORT_NOT_FOUND: 404,
  POST_NATIVE_READ_ONLY: 409,
  ACCOUNT_NOT_ACTIVE: 409,
});

export const HISTORY_ERROR_MESSAGES: Readonly<Record<HistoryErrorCode, string>> = Object.freeze({
  HISTORY_IMPORT_RUNNING: 'Já existe uma importação em andamento para esta conta. Aguarde ela terminar.',
  HISTORY_IMPORT_NOT_FOUND: 'Não encontramos esta importação.',
  POST_NATIVE_READ_ONLY:
    'Este post foi publicado direto na rede e é somente leitura aqui. Só dá para mudar a categoria e as tags.',
  ACCOUNT_NOT_ACTIVE: 'A conta precisa estar conectada para importar o histórico. Reconecte e tente de novo.',
});
