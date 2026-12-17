import { describe, expect, it } from 'vitest';
import {
  BestTimesQuery,
  ImportCommitBody,
  ImportPreviewBody,
  SeriesEndBody,
  SeriesUpdateBody,
} from './loop.js';
import { CreatePostBody, RepeatRule, ScheduleBody, ScheduleInput } from './posts.js';

const UUID = '7f9c2ba4-e88f-4e6b-9a4d-2a3a7f0e1b11';
const UUID2 = '1b6a1f8e-2c3d-4e5f-8a9b-0c1d2e3f4a5b';
const AT = '2027-01-05T09:00:00-03:00';
const row = (line: number) => ({
  line,
  date: '05/01/2027',
  time: '09:00',
  accounts: 'clinica',
  caption: 'Olá',
});

describe('[LOP-02.5] repetição no agendamento', () => {
  it('[LOP-02.5] aceita dias 1–7 sem repetir e data final opcional', () => {
    expect(RepeatRule.parse({ weekdays: [2, 4] })).toEqual({ weekdays: [2, 4], until: null });
    expect(RepeatRule.safeParse({ weekdays: [1, 2, 3, 4, 5, 6, 7], until: '2027-03-31' }).success).toBe(true);
  });

  it('[LOP-02.5] recusa dias vazios, fora de 1–7, repetidos, data final inválida e campo a mais', () => {
    expect(RepeatRule.safeParse({ weekdays: [] }).success).toBe(false);
    expect(RepeatRule.safeParse({ weekdays: [0] }).success).toBe(false);
    expect(RepeatRule.safeParse({ weekdays: [8] }).success).toBe(false);
    expect(RepeatRule.safeParse({ weekdays: [2, 2] }).success).toBe(false);
    expect(RepeatRule.safeParse({ weekdays: [2], until: '31/03/2027' }).success).toBe(false);
    expect(RepeatRule.safeParse({ weekdays: [2], until: null, extra: 1 }).success).toBe(false);
  });

  it('[LOP-02.5] `repeat` com publicar agora é recusado no campo repeat', () => {
    const result = ScheduleInput.safeParse({ now: true, repeat: { weekdays: [2] } });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.path[0] === 'repeat')).toBe(true);
    expect(ScheduleBody.safeParse({ at: AT, repeat: { weekdays: [2] } }).success).toBe(true);
  });

  it('[LOP-02.5] o `schedule` do CreatePostBody herda `repeat`', () => {
    const base = { targets: [{ accountId: UUID, format: 'PHOTO' }] };
    expect(
      CreatePostBody.safeParse({ ...base, schedule: { at: AT, repeat: { weekdays: [2] } } }).success,
    ).toBe(true);
    expect(
      CreatePostBody.safeParse({ ...base, schedule: { now: true, repeat: { weekdays: [2] } } }).success,
    ).toBe(false);
  });
});

describe('[LOP-01.3] consulta de melhor horário', () => {
  it('[LOP-01.3] de 1 a 25 contas separadas por vírgula, sem repetir', () => {
    expect(BestTimesQuery.parse({ accountIds: `${UUID},${UUID2}` })).toEqual({ accountIds: [UUID, UUID2] });
    expect(BestTimesQuery.safeParse({}).success).toBe(false);
    expect(BestTimesQuery.safeParse({ accountIds: `${UUID},${UUID}` }).success).toBe(false);
    expect(BestTimesQuery.safeParse({ accountIds: 'x' }).success).toBe(false);
    expect(BestTimesQuery.safeParse({ accountIds: Array(26).fill(UUID).join(',') }).success).toBe(false);
  });
});

describe('[LOP-03.2] séries', () => {
  it('[LOP-03.2] [LOP-03.3] corpo com `fromPostId` e nada mais', () => {
    expect(SeriesUpdateBody.safeParse({ fromPostId: UUID }).success).toBe(true);
    expect(SeriesEndBody.safeParse({ fromPostId: UUID }).success).toBe(true);
    expect(SeriesEndBody.safeParse({}).success).toBe(false);
    expect(SeriesUpdateBody.safeParse({ fromPostId: UUID, x: 1 }).success).toBe(false);
  });
});

describe('[LOP-04.1] importação', () => {
  it('[LOP-04.1] prévia com 1 a 500 linhas; campos opcionais viram texto vazio', () => {
    const parsed = ImportPreviewBody.parse({ rows: [row(2)] });
    expect(parsed.rows[0]).toEqual({ ...row(2), firstComment: '', format: '', category: '', tags: '' });
    expect(ImportPreviewBody.safeParse({ rows: [] }).success).toBe(false);
    expect(
      ImportPreviewBody.safeParse({ rows: Array.from({ length: 501 }, (_, i) => row(i + 2)) }).success,
    ).toBe(false);
    expect(ImportPreviewBody.safeParse({ rows: [{ ...row(2), extra: 'x' }] }).success).toBe(false);
  });

  it('[LOP-04.1] confirmação com nome do arquivo (≤ 200) e modo; padrão Rascunhos', () => {
    expect(ImportCommitBody.parse({ fileName: 'pauta.csv', rows: [row(2)] }).mode).toBe('DRAFTS');
    expect(ImportCommitBody.safeParse({ fileName: 'a'.repeat(201), rows: [row(2)] }).success).toBe(false);
    expect(ImportCommitBody.safeParse({ fileName: 'p.csv', mode: 'NOW', rows: [row(2)] }).success).toBe(
      false,
    );
    expect(
      ImportCommitBody.safeParse({ fileName: 'p.csv', mode: 'SCHEDULE_READY', rows: [row(2)] }).success,
    ).toBe(true);
  });

  it('[LOP-04.2] linha repetida no pedido é recusada, na prévia e na confirmação', () => {
    const preview = ImportPreviewBody.safeParse({ rows: [row(2), row(3), row(2)] });
    expect(preview.success).toBe(false);
    expect(preview.error!.issues).toEqual([
      expect.objectContaining({ path: ['rows', 2, 'line'], message: 'Linha 2 repetida' }),
    ]);
    expect(ImportCommitBody.safeParse({ fileName: 'p.csv', rows: [row(4), row(4)] }).success).toBe(false);
  });
});
