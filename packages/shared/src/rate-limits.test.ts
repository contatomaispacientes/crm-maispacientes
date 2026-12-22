import { describe, expect, it } from 'vitest';
import { RATE_LIMITS } from './rate-limits.js';

describe('[FND-07.1] limites de entrada', () => {
  it('[FND-07.1] os limites nomeados têm os valores da spec', () => {
    expect(RATE_LIMITS).toEqual({
      anonymous: { limit: 60, ttlMs: 60_000, key: 'ip' },
      authenticated: { limit: 300, ttlMs: 60_000, key: 'user' },
      auth: { limit: 5, ttlMs: 60_000, key: 'ip+email' },
      invite: { limit: 5, ttlMs: 900_000, key: 'ip+token' },
      upload: { limit: 60, ttlMs: 60_000, key: 'user+location' },
      // Spec 01 (CON-NF3).
      oauth: { limit: 20, ttlMs: 60_000, key: 'ip+user' },
      connect_invite: { limit: 30, ttlMs: 900_000, key: 'ip' },
      // Spec 02 (AGE-NF7).
      posts_write: { limit: 120, ttlMs: 60_000, key: 'user+location' },
      posts_bulk: { limit: 10, ttlMs: 60_000, key: 'user+location' },
      // Spec 04 (MET-08.3).
      metrics_read: { limit: 120, ttlMs: 60_000, key: 'user+location' },
      // Spec 06 (LOP-05.3).
      imports: { limit: 10, ttlMs: 60_000, key: 'user+location' },
      // Spec 07 (REL-05.3).
      agency_overview: { limit: 30, ttlMs: 60_000, key: 'user' },
      exports: { limit: 10, ttlMs: 60_000, key: 'user+location' },
      reports: { limit: 10, ttlMs: 60_000, key: 'user+location' },
      // Spec 08 (APR-06.3).
      approval_public: { limit: 60, ttlMs: 60_000, key: 'ip+token' },
      // Spec 09 (NOT-05.3).
      notifications_read: { limit: 120, ttlMs: 60_000, key: 'user' },
      notifications_write: { limit: 60, ttlMs: 60_000, key: 'user' },
      // Spec 14 (MCP-05.3).
      mcp_tools: { limit: 60, ttlMs: 60_000, key: 'authorization' },
      mcp_media: { limit: 30, ttlMs: 3_600_000, key: 'authorization' },
      mcp_token: { limit: 30, ttlMs: 60_000, key: 'ip' },
      mcp_register: { limit: 10, ttlMs: 3_600_000, key: 'ip' },
      mcp_authorize: { limit: 30, ttlMs: 60_000, key: 'ip' },
      // Spec 15 (HIS-05.4).
      history_import: { limit: 10, ttlMs: 3_600_000, key: 'user' },
    });
  });

  it('[HIS-05.4] history_import: 10 importações por hora por usuário', () => {
    expect(RATE_LIMITS.history_import).toEqual({ limit: 10, ttlMs: 3_600_000, key: 'user' });
  });

  it('[APR-06.3] approval_public: 60 por minuto por IP e token do link', () => {
    expect(RATE_LIMITS.approval_public).toEqual({ limit: 60, ttlMs: 60_000, key: 'ip+token' });
  });

  it('[NOT-05.3] notifications_read 120/min e notifications_write 60/min, por usuário', () => {
    expect(RATE_LIMITS.notifications_read).toEqual({ limit: 120, ttlMs: 60_000, key: 'user' });
    expect(RATE_LIMITS.notifications_write).toEqual({ limit: 60, ttlMs: 60_000, key: 'user' });
  });

  it('[AGE-NF7] posts_write: 120 escritas por minuto por usuário e sub-conta', () => {
    expect(RATE_LIMITS.posts_write).toEqual({ limit: 120, ttlMs: 60_000, key: 'user+location' });
  });

  it('[LOP-05.3] imports: 10 importações por minuto por usuário e sub-conta', () => {
    expect(RATE_LIMITS.imports).toEqual({ limit: 10, ttlMs: 60_000, key: 'user+location' });
  });

  it('[REL-05.3] agency_overview por usuário; exports e reports por usuário e sub-conta', () => {
    expect(RATE_LIMITS.agency_overview).toEqual({ limit: 30, ttlMs: 60_000, key: 'user' });
    expect(RATE_LIMITS.exports).toEqual({ limit: 10, ttlMs: 60_000, key: 'user+location' });
    expect(RATE_LIMITS.reports).toEqual({ limit: 10, ttlMs: 60_000, key: 'user+location' });
  });

  it('[FND-07.1] os limites não podem ser alterados em tempo de execução', () => {
    expect(Object.isFrozen(RATE_LIMITS)).toBe(true);
    expect(Object.isFrozen(RATE_LIMITS.auth)).toBe(true);
  });
});
