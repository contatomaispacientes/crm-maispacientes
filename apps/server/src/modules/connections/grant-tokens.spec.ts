import { SOCIAL_AUTH_PROVIDERS } from '@crmsociais/shared';
import { describe, expect, it } from 'vitest';
import { REFRESH_WINDOW_MS, refreshDue } from './grant-tokens.service';

const NOW = new Date('2026-12-09T12:00:00Z');
const inMinutes = (m: number) => new Date(NOW.getTime() + m * 60_000);

describe('janela de renovação por provedor (Regra 5)', () => {
  it('[CON-05.1] TikTok renova quando falta 1 h ou menos', () => {
    expect(refreshDue('TIKTOK', inMinutes(61), NOW)).toBe(false);
    expect(refreshDue('TIKTOK', inMinutes(60), NOW)).toBe(true);
    expect(refreshDue('TIKTOK', inMinutes(-5), NOW)).toBe(true);
  });

  it('[CON-05.1] Google renova quando faltam 5 min ou menos', () => {
    expect(refreshDue('GOOGLE', inMinutes(6), NOW)).toBe(false);
    expect(refreshDue('GOOGLE', inMinutes(5), NOW)).toBe(true);
  });

  it('[CON-05.1] a Meta não renova sem a pessoa; sem prazo não há o que renovar', () => {
    expect(refreshDue('META_FACEBOOK', inMinutes(1), NOW)).toBe(false);
    expect(refreshDue('META_INSTAGRAM', inMinutes(1), NOW)).toBe(false);
    expect(refreshDue('TIKTOK', null, NOW)).toBe(false);
  });

  it('[CON-NF5] toda janela começa antes dos 7 dias e cabe no acesso curto da rede', () => {
    for (const provider of SOCIAL_AUTH_PROVIDERS) {
      const window = REFRESH_WINDOW_MS[provider];
      if (window !== undefined) expect(window).toBeLessThanOrEqual(7 * 86_400_000);
    }
    // Acesso de 24 h (TikTok) e de 1 h (Google): a janela é menor que a vida do token.
    expect(REFRESH_WINDOW_MS.TIKTOK).toBeLessThan(24 * 3_600_000);
    expect(REFRESH_WINDOW_MS.GOOGLE).toBeLessThan(3_600_000);
  });
});
