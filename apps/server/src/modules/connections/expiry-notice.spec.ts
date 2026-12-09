import { describe, expect, it } from 'vitest';
import { socialHealthDay } from '../scheduling/cleanup-day';
import { expiryNoticeKind } from './expiry-notice';

const now = new Date('2026-12-09T12:00:00Z');
const inHours = (h: number) => new Date(now.getTime() + h * 3_600_000);

describe('[CON-06.2] marco do aviso de validade', () => {
  it('[CON-06.2] entre 1 e 7 dias → 7 dias; com 1 dia ou menos → só o de 1 dia', () => {
    expect(expiryNoticeKind(inHours(7 * 24), now)).toBe('EXPIRY_7D');
    expect(expiryNoticeKind(inHours(24 + 1), now)).toBe('EXPIRY_7D');
    expect(expiryNoticeKind(inHours(24), now)).toBe('EXPIRY_1D');
    expect(expiryNoticeKind(inHours(1), now)).toBe('EXPIRY_1D');
  });

  it('[CON-06.2] longe demais ou já vencido → nenhum aviso', () => {
    expect(expiryNoticeKind(inHours(7 * 24 + 1), now)).toBeNull();
    expect(expiryNoticeKind(now, now)).toBeNull();
    expect(expiryNoticeKind(inHours(-1), now)).toBeNull();
  });
});

describe('[CON-05.5] horário da verificação diária (05:00 em America/Sao_Paulo)', () => {
  it('[CON-05.5] antes das 05:00 locais ainda não é hora; depois vale o dia local', () => {
    expect(socialHealthDay(new Date('2026-12-01T07:59:59Z'))).toBeNull();
    expect(socialHealthDay(new Date('2026-12-01T08:00:00Z'))).toBe('2026-12-01');
    expect(socialHealthDay(new Date('2026-12-02T02:59:59Z'))).toBe('2026-12-01');
  });
});
