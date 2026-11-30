import { describe, expect, it } from 'vitest';
import { DEFAULT_TIMEZONE, isValidIanaTimezone } from './date.js';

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
