import { describe, expect, it } from 'vitest';
import {
  daysLeft,
  EXPIRY_WARNING_DAYS,
  INVITE_VALIDITY,
  NO_ELIGIBLE_HINTS,
  OAUTH_ERROR_MESSAGES,
  OAUTH_RETURN_ERRORS,
  PROVIDER_PLATFORMS,
  PROVIDER_SLUG,
  REAUTH_REASON_LABELS,
  REQUIRED_SCOPES,
  SOCIAL_AUTH_PROVIDERS,
  SOCIAL_PLATFORMS,
  SOCIAL_REAUTH_REASONS,
  type SocialAuthProvider,
} from './social.js';

/** Um escopo de publicação e um de métricas por rede atendida (tabela de escopos do design). */
const PUBLISH_AND_METRICS: Record<SocialAuthProvider, { publish: string[]; metrics: string[] }> = {
  META_FACEBOOK: {
    publish: ['pages_manage_posts', 'instagram_content_publish'],
    metrics: ['read_insights', 'instagram_manage_insights'],
  },
  META_INSTAGRAM: {
    publish: ['instagram_business_content_publish'],
    metrics: ['instagram_business_manage_insights'],
  },
  TIKTOK: { publish: ['video.publish'], metrics: ['user.info.stats', 'video.list'] },
  GOOGLE: {
    publish: ['https://www.googleapis.com/auth/youtube.upload'],
    metrics: ['https://www.googleapis.com/auth/yt-analytics.readonly'],
  },
};

describe('[CON-01.1] provedores e escopos', () => {
  it.each(SOCIAL_AUTH_PROVIDERS)('[CON-01.1] %s pede escopos de publicação e de métricas', (provider) => {
    const { publish, metrics } = PUBLISH_AND_METRICS[provider];
    expect(REQUIRED_SCOPES[provider]).toEqual(expect.arrayContaining([...publish, ...metrics]));
  });

  it('[CON-01.1] os escopos são exatamente os da tabela do design', () => {
    const google = (name: string) => `https://www.googleapis.com/auth/${name}`;
    expect(REQUIRED_SCOPES).toEqual({
      META_FACEBOOK: [
        'pages_show_list',
        'pages_manage_posts',
        'pages_read_engagement',
        'read_insights',
        'business_management',
        'instagram_basic',
        'instagram_content_publish',
        'instagram_manage_insights',
      ],
      META_INSTAGRAM: [
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_insights',
      ],
      TIKTOK: ['user.info.basic', 'user.info.stats', 'video.publish', 'video.list'],
      GOOGLE: [google('youtube.upload'), google('youtube.readonly'), google('yt-analytics.readonly')],
    });
  });

  it('[CON-01.1] cada provedor tem redes, slug de callback e dica sem contas elegíveis', () => {
    expect(PROVIDER_PLATFORMS).toEqual({
      META_FACEBOOK: ['FACEBOOK', 'INSTAGRAM'],
      META_INSTAGRAM: ['INSTAGRAM'],
      TIKTOK: ['TIKTOK'],
      GOOGLE: ['YOUTUBE'],
    });
    expect(PROVIDER_SLUG).toEqual({
      META_FACEBOOK: 'meta-facebook',
      META_INSTAGRAM: 'meta-instagram',
      TIKTOK: 'tiktok',
      GOOGLE: 'google',
    });
    expect(new Set(SOCIAL_AUTH_PROVIDERS.flatMap((p) => PROVIDER_PLATFORMS[p]))).toEqual(
      new Set(SOCIAL_PLATFORMS),
    );
    expect(Object.keys(NO_ELIGIBLE_HINTS).sort()).toEqual([...SOCIAL_AUTH_PROVIDERS].sort());
  });

  it('[CON-01.1] todo motivo de reconexão e erro de retorno tem texto em português', () => {
    expect(Object.keys(REAUTH_REASON_LABELS).sort()).toEqual([...SOCIAL_REAUTH_REASONS].sort());
    expect(Object.keys(OAUTH_ERROR_MESSAGES).sort()).toEqual([...OAUTH_RETURN_ERRORS].sort());
    expect([...OAUTH_RETURN_ERRORS].sort()).toEqual([
      'NO_ELIGIBLE_ACCOUNTS',
      'OAUTH_DENIED',
      'OAUTH_SCOPES_MISSING',
      'OAUTH_STATE_INVALID',
      'PLATFORM_UNAVAILABLE',
      'RECONNECT_ACCOUNT_MISMATCH',
    ]);
    for (const text of [...Object.values(REAUTH_REASON_LABELS), ...Object.values(OAUTH_ERROR_MESSAGES)]) {
      expect(text.length).toBeGreaterThan(5);
    }
  });
});

describe('[CON-04.2] validade em dias', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const at = (ms: number) => new Date(now.getTime() + ms);
  const DAY = 86_400_000;

  it('[CON-04.2] arredonda para cima e nunca fica negativo', () => {
    expect(daysLeft(at(7 * DAY), now)).toBe(7);
    expect(daysLeft(at(6 * DAY + 1), now)).toBe(7);
    expect(daysLeft(at(1), now)).toBe(1);
    expect(daysLeft(now, now)).toBe(0);
    expect(daysLeft(at(-3 * DAY), now)).toBe(0);
  });

  it('[CON-04.2] o destaque começa com 7 dias', () => {
    expect(EXPIRY_WARNING_DAYS).toBe(7);
  });
});

describe('[CON-09.6] validade do convite', () => {
  it('[CON-09.6] de 1 a 30 dias, padrão 7', () => {
    expect(INVITE_VALIDITY).toEqual({ min: 1, max: 30, default: 7 });
  });
});
