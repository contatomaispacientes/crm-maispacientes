import { describe, expect, it } from 'vitest';
import { RETRY_DELAYS_MIN, retryDelayMs } from './publish.service';

describe('retryDelayMs', () => {
  it('[AGE-08.1] 1, 2, 5, 10 e 30 min; depois da 5ª não há outra (AGE-08.2)', () => {
    expect(RETRY_DELAYS_MIN).toEqual([1, 2, 5, 10, 30]);
    expect([0, 1, 2, 3, 4].map((n) => retryDelayMs(n)! / 60_000)).toEqual([1, 2, 5, 10, 30]);
    expect(retryDelayMs(5)).toBeNull();
  });
});
