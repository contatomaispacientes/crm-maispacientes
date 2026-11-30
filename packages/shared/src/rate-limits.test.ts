import { describe, expect, it } from 'vitest';
import { RATE_LIMITS } from './rate-limits.js';

describe('[FND-07.1] limites de entrada', () => {
  it('[FND-07.1] os cinco limites nomeados têm os valores da spec', () => {
    expect(RATE_LIMITS).toEqual({
      anonymous: { limit: 60, ttlMs: 60_000, key: 'ip' },
      authenticated: { limit: 300, ttlMs: 60_000, key: 'user' },
      auth: { limit: 5, ttlMs: 60_000, key: 'ip+email' },
      invite: { limit: 5, ttlMs: 900_000, key: 'ip+token' },
      upload: { limit: 60, ttlMs: 60_000, key: 'user+location' },
    });
  });

  it('[FND-07.1] os limites não podem ser alterados em tempo de execução', () => {
    expect(Object.isFrozen(RATE_LIMITS)).toBe(true);
    expect(Object.isFrozen(RATE_LIMITS.auth)).toBe(true);
  });
});
