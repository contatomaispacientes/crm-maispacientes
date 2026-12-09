import { describe, expect, it } from 'vitest';
import {
  aggregatePostStatus,
  POST_FAILURE_MESSAGES,
  POST_HOLD_MESSAGES,
  POST_HOLD_REASONS,
  POST_FAILURE_REASONS,
  type PostStatus,
  type PostTargetStatus,
} from './posts.js';

describe('[AGE-01.5] status do post derivado dos destinos', () => {
  const cases: [PostTargetStatus[], PostStatus][] = [
    [['CANCELED'], 'CANCELED'],
    [['CANCELED', 'CANCELED'], 'CANCELED'],
    [['DRAFT'], 'DRAFT'],
    [['DRAFT', 'SCHEDULED'], 'DRAFT'],
    [['DRAFT', 'PUBLISHING'], 'DRAFT'],
    [['QUEUED', 'SCHEDULED'], 'PUBLISHING'],
    [['PUBLISHING', 'PUBLISHED'], 'PUBLISHING'],
    [['RETRYING', 'ON_HOLD'], 'PUBLISHING'],
    [['ON_HOLD', 'SCHEDULED'], 'ON_HOLD'],
    [['ON_HOLD', 'FAILED'], 'ON_HOLD'],
    [['SCHEDULED', 'PUBLISHED'], 'SCHEDULED'],
    [['SCHEDULED', 'CANCELED'], 'SCHEDULED'],
    [['PUBLISHED', 'PUBLISHED'], 'PUBLISHED'],
    [['PUBLISHED', 'CANCELED'], 'PUBLISHED'],
    [['FAILED'], 'FAILED'],
    [['FAILED', 'CANCELED'], 'FAILED'],
    [['PUBLISHED', 'FAILED'], 'PARTIALLY_FAILED'],
    [['PUBLISHED', 'FAILED', 'CANCELED'], 'PARTIALLY_FAILED'],
    [[], 'DRAFT'],
  ];

  for (const [targets, expected] of cases) {
    it(`[AGE-01.5] [${targets.join(', ')}] → ${expected}`, () => {
      expect(aggregatePostStatus(targets)).toBe(expected);
    });
  }
});

describe('[AGE-08.3] mensagens em pt-BR', () => {
  it('[AGE-08.3] todo motivo de falha e de retenção tem mensagem', () => {
    for (const reason of POST_FAILURE_REASONS) expect(POST_FAILURE_MESSAGES[reason]).toBeTruthy();
    for (const reason of POST_HOLD_REASONS) expect(POST_HOLD_MESSAGES[reason]).toBeTruthy();
    expect(Object.isFrozen(POST_FAILURE_MESSAGES)).toBe(true);
  });
});
