import { describe, expect, it } from 'vitest';
import {
  HISTORY_DAILY_DETECT_LIMIT,
  HISTORY_DAYS,
  HISTORY_ERROR_CODES,
  HISTORY_ERROR_MESSAGES,
  HISTORY_ERROR_STATUS,
  HISTORY_IMPORT_FAILURE_MESSAGES,
  HISTORY_IMPORT_FAILURES,
  HISTORY_IMPORT_MONTHS,
  HISTORY_IMPORT_STATUS_LABELS,
  HISTORY_IMPORT_STATUSES,
} from './history.js';
import { POST_ORIGIN_LABELS, POST_ORIGINS, postOriginOf } from './labels.js';
import {
  dueMetricStage,
  METRIC_LADDER_STAGES,
  METRIC_STAGE_IMPORT_HINT,
  METRIC_STAGE_LABELS,
  METRIC_STAGES,
} from './metrics.js';
import {
  HistoryImportBatchResult,
  HistoryImportList,
  HistoryImportView,
  StartHistoryImportBody,
} from './schemas/history.js';
import { LabelFilter } from './schemas/labels.js';
import { MetricStageEnum } from './schemas/metrics.js';

const ID_A = '0b6f0f3e-7a1c-4c11-9d6e-6f1a2b3c4d5e';
const ID_B = '1c7a1f4e-8b2d-4d22-8e7f-7a2b3c4d5e6f';

const view = {
  id: ID_A,
  accountId: ID_B,
  status: 'RUNNING',
  since: '2025-12-22',
  auto: false,
  postsFound: 20,
  postsImported: 18,
  postsSkipped: 2,
  daysImported: 0,
  failureMessage: null,
  createdAt: '2026-12-22T10:00:00.000Z',
  startedAt: '2026-12-22T10:00:05.000Z',
  finishedAt: null,
};

describe('[HIS-01.1] [HIS-01.5] importação: períodos, situações e andamento', () => {
  it('[HIS-01.1] períodos de 3, 6, 12 ou 24 meses; padrão 12', () => {
    expect(HISTORY_IMPORT_MONTHS).toEqual([3, 6, 12, 24]);
    expect(StartHistoryImportBody.parse({})).toEqual({ months: 12 });
    for (const months of HISTORY_IMPORT_MONTHS)
      expect(StartHistoryImportBody.parse({ months })).toEqual({ months });
    for (const months of [0, 1, 7, 36, 12.5, '12']) {
      expect(StartHistoryImportBody.safeParse({ months }).success).toBe(false);
    }
    expect(StartHistoryImportBody.safeParse({ months: 12, accountId: ID_A }).success).toBe(false);
  });

  it('[HIS-01.5] situações com rótulo pt-BR', () => {
    expect(HISTORY_IMPORT_STATUS_LABELS).toEqual({
      QUEUED: 'Na fila',
      RUNNING: 'Importando',
      DONE: 'Concluída',
      PARTIAL: 'Concluída em parte',
      FAILED: 'Falhou',
      CANCELED: 'Cancelada',
    });
    expect(Object.keys(HISTORY_IMPORT_STATUS_LABELS).sort()).toEqual([...HISTORY_IMPORT_STATUSES].sort());
  });

  it('[HIS-01.5] motivos de PARTIAL e FAILED em pt-BR', () => {
    for (const failure of HISTORY_IMPORT_FAILURES) {
      expect(HISTORY_IMPORT_FAILURE_MESSAGES[failure].length).toBeGreaterThan(10);
    }
    expect(HISTORY_IMPORT_FAILURE_MESSAGES.PLATFORM_UNAVAILABLE).toContain('5 tentativas');
  });

  it('[HIS-01.5] HistoryImportView, lista e resultado do lote são estritos', () => {
    expect(HistoryImportView.parse(view)).toEqual(view);
    expect(HistoryImportView.safeParse({ ...view, cursor: 'abc' }).success).toBe(false);
    expect(HistoryImportView.safeParse({ ...view, postsFound: -1 }).success).toBe(false);
    expect(HistoryImportView.safeParse({ ...view, status: 'PAUSED' }).success).toBe(false);
    expect(HistoryImportList.parse({ items: [view] }).items).toHaveLength(1);
    expect(HistoryImportBatchResult.parse({ started: 3, skipped: 1 })).toEqual({ started: 3, skipped: 1 });
    expect(HistoryImportBatchResult.safeParse({ started: 3 }).success).toBe(false);
  });

  it('[HIS-03.4] [HIS-04.1] 90 dias de histórico diário; até 50 posts por dia na detecção', () => {
    expect(HISTORY_DAYS).toBe(90);
    expect(HISTORY_DAILY_DETECT_LIMIT).toBe(50);
  });
});

describe('[HIS-01.4] [HIS-02.7] [HIS-05.2] erros de domínio', () => {
  it('[HIS-01.4] [HIS-02.7] [HIS-05.2] todo código tem status e mensagem pt-BR', () => {
    expect([...HISTORY_ERROR_CODES].sort()).toEqual(
      [
        'ACCOUNT_NOT_ACTIVE',
        'HISTORY_IMPORT_NOT_FOUND',
        'HISTORY_IMPORT_RUNNING',
        'POST_NATIVE_READ_ONLY',
      ].sort(),
    );
    for (const code of HISTORY_ERROR_CODES) expect(HISTORY_ERROR_MESSAGES[code].length).toBeGreaterThan(10);
    expect(HISTORY_ERROR_STATUS).toEqual({
      HISTORY_IMPORT_RUNNING: 409,
      HISTORY_IMPORT_NOT_FOUND: 404,
      POST_NATIVE_READ_ONLY: 409,
      ACCOUNT_NOT_ACTIVE: 409,
    });
  });
});

describe('[HIS-02.6] origem "Publicado na rede"', () => {
  it('[HIS-02.6] NATIVE é uma origem com rótulo e vem antes das outras', () => {
    expect(POST_ORIGINS).toContain('NATIVE');
    expect(POST_ORIGIN_LABELS.NATIVE).toBe('Publicado na rede');
    expect(postOriginOf({ native: true, queueId: null, seriesId: null, importId: null })).toBe('NATIVE');
    expect(postOriginOf({ native: false, queueId: null, seriesId: null, importId: null })).toBe('COMPOSER');
  });

  it('[HIS-02.6] o filtro de origem aceita NATIVE', () => {
    expect(LabelFilter.parse({ origins: 'NATIVE,COMPOSER' })).toEqual({ origins: ['NATIVE', 'COMPOSER'] });
    expect(LabelFilter.safeParse({ origins: [...POST_ORIGINS] }).success).toBe(true);
  });
});

describe('[HIS-03.3] marco "Na importação"', () => {
  const pub = new Date('2026-12-01T12:00:00Z');
  const at = (hours: number) => new Date(pub.getTime() + hours * 3_600_000);

  it('[HIS-03.3] IMPORT é um marco com rótulo e dica, fora da escada', () => {
    expect(METRIC_STAGES).toContain('IMPORT');
    expect(METRIC_LADDER_STAGES).toEqual(['T1H', 'T24H', 'T7D']);
    expect(MetricStageEnum.parse('IMPORT')).toBe('IMPORT');
    expect(METRIC_STAGE_LABELS.IMPORT).toBe('Na importação');
    expect(METRIC_STAGE_IMPORT_HINT).toBe(
      'Valor acumulado até o dia da importação; posts antigos não são atualizados.',
    );
  });

  it('[HIS-03.2] post importado com menos de 7 dias segue a escada a partir da importação', () => {
    // Importado com 2 h: T1H já coberto; T24H devido com 24 h.
    expect(dueMetricStage(pub, at(3), 'IMPORT', at(2))).toBeNull();
    expect(dueMetricStage(pub, at(24), 'IMPORT', at(2))).toBe('T24H');
    // Importado com 3 dias: só falta T7D.
    expect(dueMetricStage(pub, at(4 * 24), 'IMPORT', at(3 * 24))).toBeNull();
    expect(dueMetricStage(pub, at(7 * 24), 'IMPORT', at(3 * 24))).toBe('T7D');
    // Importado com 7 dias ou mais: nada mais a coletar.
    expect(dueMetricStage(pub, at(7 * 24 + 1), 'IMPORT', at(7 * 24))).toBeNull();
  });
});
