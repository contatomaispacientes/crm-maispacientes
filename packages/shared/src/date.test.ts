import { describe, expect, it } from 'vitest';
import { DEFAULT_TIMEZONE, isValidIanaTimezone, startOfDayInTimeZone } from './date.js';

describe('[FND-04.3] fuso horário IANA', () => {
  it('[FND-04.3] padrão é America/Sao_Paulo', () => {
    expect(DEFAULT_TIMEZONE).toBe('America/Sao_Paulo');
  });

  it.each(['America/Sao_Paulo', 'America/Manaus', 'America/Noronha', 'Europe/Lisbon', 'UTC'])(
    '[FND-04.3] %s é válido',
    (tz) => {
      expect(isValidIanaTimezone(tz)).toBe(true);
    },
  );

  it.each(['Brasil/Sao_Paulo', 'america/sao_paulo', 'GMT-3', '-03:00', '+03:00', '', 'Etc/../../passwd'])(
    '[FND-04.3] %j é inválido',
    (tz) => {
      expect(isValidIanaTimezone(tz)).toBe(false);
    },
  );
});

describe('[FND-10.2] começo do dia num fuso', () => {
  it.each<[string, string, number, string]>([
    ['2026-03-10', 'America/Sao_Paulo', 0, '2026-03-10T03:00:00.000Z'],
    ['2026-03-10', 'America/Sao_Paulo', 1, '2026-03-11T03:00:00.000Z'],
    ['2026-12-31', 'America/Sao_Paulo', 1, '2027-01-01T03:00:00.000Z'],
    ['2028-02-28', 'America/Sao_Paulo', 1, '2028-02-29T03:00:00.000Z'],
    ['2026-03-10', 'UTC', 0, '2026-03-10T00:00:00.000Z'],
    ['2026-03-10', 'Asia/Kolkata', 0, '2026-03-09T18:30:00.000Z'],
    // Horário de verão antigo do Brasil: em 04/11/2018 a meia-noite não existiu (o dia começou à 1h).
    ['2018-11-04', 'America/Sao_Paulo', 0, '2018-11-04T03:00:00.000Z'],
    ['2019-02-17', 'America/Sao_Paulo', 0, '2019-02-17T03:00:00.000Z'],
  ])('[FND-10.2] %s em %s (+%i dia)', (date, zone, plusDays, expected) => {
    expect(startOfDayInTimeZone(date, zone, plusDays).toISOString()).toBe(expected);
  });
});
