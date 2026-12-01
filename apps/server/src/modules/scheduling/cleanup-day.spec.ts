import { describe, expect, it } from 'vitest';
import { cleanupDay } from './cleanup-day';

describe('[FND-09.5] horário da limpeza diária (04:00 em America/Sao_Paulo)', () => {
  it('[FND-09.5] antes das 04:00 locais ainda não é hora', () => {
    expect(cleanupDay(new Date('2026-12-01T06:59:59Z'))).toBeNull();
    expect(cleanupDay(new Date('2026-12-01T03:00:00Z'))).toBeNull(); // meia-noite local
  });

  it('[FND-09.5] das 04:00 em diante vale o dia local, também quando em UTC já é o dia seguinte', () => {
    expect(cleanupDay(new Date('2026-12-01T07:00:00Z'))).toBe('2026-12-01');
    expect(cleanupDay(new Date('2026-12-02T02:59:59Z'))).toBe('2026-12-01');
  });
});
