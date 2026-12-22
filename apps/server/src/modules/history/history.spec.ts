import { describe, expect, it } from 'vitest';
import { cutCaption, nextLadderAt } from './history-runner.service';
import { historySinceDate } from './history-store';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('[HIS-03.2] próximo marco da escada de um post importado', () => {
  const published = new Date('2027-01-10T12:00:00.000Z');
  const at = (ms: number) => new Date(published.getTime() + ms);

  it('[HIS-03.2] antes de 1 h, o próximo é o T+1h; entre 1 h e 24 h, o T+24h; até 7 dias, o T+7d', () => {
    expect(nextLadderAt(published, at(30 * 60_000))).toEqual(at(HOUR));
    expect(nextLadderAt(published, at(5 * HOUR))).toEqual(at(24 * HOUR));
    expect(nextLadderAt(published, at(3 * DAY))).toEqual(at(7 * DAY));
  });

  it('[HIS-03.2] com 7 dias ou mais, o valor da importação é o final', () => {
    expect(nextLadderAt(published, at(7 * DAY))).toBeNull();
    expect(nextLadderAt(published, at(400 * DAY))).toBeNull();
  });
});

describe('[HIS-01.1] início do período', () => {
  it('[HIS-01.1] conta os meses no dia local da sub-conta', () => {
    // 02:00 UTC de 01/03 ainda é 28/02 em São Paulo.
    expect(historySinceDate(new Date('2027-03-01T02:00:00.000Z'), 12, 'America/Sao_Paulo')).toBe(
      '2026-02-28',
    );
    expect(historySinceDate(new Date('2027-06-15T12:00:00.000Z'), 3, 'America/Sao_Paulo')).toBe('2027-03-15');
  });

  it('[HIS-01.1] fim de mês não pula para o mês seguinte', () => {
    expect(historySinceDate(new Date('2027-03-31T15:00:00.000Z'), 1, 'America/Sao_Paulo')).toBe('2027-02-28');
    expect(historySinceDate(new Date('2028-05-31T15:00:00.000Z'), 24, 'UTC')).toBe('2026-05-31');
  });
});

describe('[HIS-02.1] legenda', () => {
  it('[HIS-02.1] corta em 65.000 caracteres sem partir emoji', () => {
    expect(cutCaption('curta')).toBe('curta');
    const long = '😀'.repeat(65_001);
    const cut = cutCaption(long);
    expect(Array.from(cut)).toHaveLength(65_000);
    expect(cut.endsWith('😀')).toBe(true);
  });
});
