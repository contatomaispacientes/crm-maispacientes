import { describe, expect, it } from 'vitest';
import { COMMENT_RETRY_DELAYS_MIN, commentRetryDelayMs } from './comment.service';

describe('commentRetryDelayMs', () => {
  it('[CMP-11.4] 1, 2, 5, 10 e 30 min, como o AGE-08.1; depois da 5ª não há outra', () => {
    expect(COMMENT_RETRY_DELAYS_MIN).toEqual([1, 2, 5, 10, 30]);
    expect([0, 1, 2, 3, 4].map((n) => commentRetryDelayMs(n)! / 60_000)).toEqual([1, 2, 5, 10, 30]);
    expect(commentRetryDelayMs(5)).toBeNull();
  });
});
