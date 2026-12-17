import { describe, expect, it } from 'vitest';
import {
  ALERT_DEFAULTS,
  ALERT_LIMITS,
  daysInMonth,
  ENGAGEMENT_DROP_MIN_POSTS,
  engagementDropOf,
  GOAL_LIMITS,
  GOAL_METRIC_LABELS,
  GOAL_METRICS,
  GOAL_STATUS_LABELS,
  GOAL_STATUSES,
  goalCurrentFromKpis,
  goalProgress,
  isoWeekKey,
  ratePct,
} from './goals.js';
import type { Kpi } from './metrics.js';
import { KPIS } from './metrics.js';
import { goalValueLabel } from './notifications.js';
import { AUDIT_ACTIONS } from './schemas/audit.js';
import { GoalsBody, GoalsProgressQuery } from './schemas/goals.js';

const alerts = { ...ALERT_DEFAULTS };
const base = { dayOfMonth: 10, daysInMonth: 30, closed: false } as const;

describe('[MTA-01.1] catálogo das metas', () => {
  it('[MTA-01.1] quatro indicadores com rótulo e limites', () => {
    expect(GOAL_METRICS).toEqual(['POSTS', 'REACH', 'ENGAGEMENT_RATE', 'FOLLOWER_GROWTH']);
    expect(GOAL_METRIC_LABELS).toEqual({
      POSTS: 'Posts publicados',
      REACH: 'Alcance',
      ENGAGEMENT_RATE: 'Taxa de engajamento',
      FOLLOWER_GROWTH: 'Novos seguidores',
    });
    expect(GOAL_LIMITS.POSTS).toEqual({ min: 1, max: 1_000, decimals: 0 });
    expect(GOAL_LIMITS.REACH.max).toBe(100_000_000);
    expect(GOAL_LIMITS.ENGAGEMENT_RATE).toEqual({ min: 0.1, max: 100, decimals: 2 });
    expect(GOAL_LIMITS.FOLLOWER_GROWTH.max).toBe(1_000_000);
    expect(GOAL_STATUSES.map((s) => GOAL_STATUS_LABELS[s])).toEqual([
      'Atingida',
      'No ritmo',
      'Abaixo do ritmo',
      'Sem dados',
    ]);
  });

  it('[MTA-01.3] ação de auditoria goals.updated', () => {
    expect(AUDIT_ACTIONS).toContain('goals.updated');
  });
});

describe('[MTA-01.2] valor atual a partir dos KPIs', () => {
  const kpis = Object.fromEntries(KPIS.map((k) => [k, { value: null }])) as Record<
    Kpi,
    { value: number | null }
  >;
  it('[MTA-01.2] cada meta lê o KPI do overview; a taxa vira percentual', () => {
    const values = {
      ...kpis,
      posts: { value: 8 },
      reach: { value: 1200 },
      engagementRate: { value: 0.0312 },
      followerGrowth: { value: -3 },
    };
    expect(goalCurrentFromKpis('POSTS', values)).toBe(8);
    expect(goalCurrentFromKpis('REACH', values)).toBe(1200);
    expect(goalCurrentFromKpis('ENGAGEMENT_RATE', values)).toBe(3.12);
    expect(goalCurrentFromKpis('FOLLOWER_GROWTH', values)).toBe(-3);
    expect(goalCurrentFromKpis('REACH', kpis)).toBeNull();
    expect(ratePct(0.1 + 0.2)).toBe(30);
  });
});

describe('[MTA-02.1] goalProgress', () => {
  it('[MTA-02.1] ritmo linear contando hoje', () => {
    expect(goalProgress({ ...base, metric: 'POSTS', target: 30, current: 10 })).toEqual({
      expected: 10,
      status: 'ON_TRACK',
      ratio: 10 / 30,
    });
    expect(goalProgress({ ...base, metric: 'POSTS', target: 30, current: 9 }).status).toBe('BEHIND');
    expect(goalProgress({ ...base, metric: 'REACH', target: 1000, current: 1000 }).status).toBe('ACHIEVED');
    expect(
      goalProgress({ ...base, metric: 'POSTS', target: 8, current: 0, dayOfMonth: 1, daysInMonth: 31 })
        .expected,
    ).toBe(0.2581);
  });

  it('[MTA-02.1] mês fechado: o esperado é a meta inteira', () => {
    const closed = { ...base, closed: true };
    expect(goalProgress({ ...closed, metric: 'POSTS', target: 30, current: 29 })).toMatchObject({
      expected: 30,
      status: 'BEHIND',
    });
    expect(goalProgress({ ...closed, metric: 'POSTS', target: 30, current: 30 }).status).toBe('ACHIEVED');
  });

  it('[MTA-02.1] Taxa de engajamento não acumula: compara direto com a meta', () => {
    expect(
      goalProgress({ ...base, dayOfMonth: 1, metric: 'ENGAGEMENT_RATE', target: 3, current: 2.9 }),
    ).toMatchObject({
      expected: 3,
      status: 'BEHIND',
    });
    expect(goalProgress({ ...base, metric: 'ENGAGEMENT_RATE', target: 3, current: 3 }).status).toBe(
      'ACHIEVED',
    );
  });

  it('[MTA-02.1] a taxa é comparada nas casas da meta, como é exibida', () => {
    // 2,9996% aparece "3%" (goalValueLabel, 2 casas): atinge a meta de 3%, não fica "abaixo do ritmo".
    expect(goalValueLabel('ENGAGEMENT_RATE', 2.9996)).toBe(goalValueLabel('ENGAGEMENT_RATE', 3));
    expect(goalProgress({ ...base, metric: 'ENGAGEMENT_RATE', target: 3, current: 2.9996 })).toMatchObject({
      status: 'ACHIEVED',
      ratio: 1,
    });
    // 2,994% aparece "2,99%": continua abaixo.
    expect(goalProgress({ ...base, metric: 'ENGAGEMENT_RATE', target: 3, current: 2.994 }).status).toBe(
      'BEHIND',
    );
  });

  it('[MTA-02.1] indicador nulo → NO_DATA', () => {
    expect(goalProgress({ ...base, metric: 'REACH', target: 1000, current: null })).toEqual({
      expected: 333.3333,
      status: 'NO_DATA',
      ratio: null,
    });
  });

  it('[MTA-02.1] último dia do mês: esperado = meta', () => {
    expect(
      goalProgress({
        metric: 'POSTS',
        target: 7,
        current: 6,
        dayOfMonth: 31,
        daysInMonth: 31,
        closed: false,
      }),
    ).toMatchObject({
      expected: 7,
      status: 'BEHIND',
    });
  });

  it('[MTA-02.1] fevereiro: 28 e 29 dias', () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2026, 12)).toBe(31);
    expect(
      goalProgress({
        metric: 'POSTS',
        target: 28,
        current: 14,
        dayOfMonth: 14,
        daysInMonth: 28,
        closed: false,
      }),
    ).toMatchObject({
      expected: 14,
      status: 'ON_TRACK',
    });
    expect(
      goalProgress({
        metric: 'POSTS',
        target: 29,
        current: 14,
        dayOfMonth: 15,
        daysInMonth: 29,
        closed: false,
      }).status,
    ).toBe('BEHIND');
  });

  it('[MTA-02.1] crescimento negativo de seguidores fica abaixo do ritmo', () => {
    expect(goalProgress({ ...base, metric: 'FOLLOWER_GROWTH', target: 100, current: -5 }).status).toBe(
      'BEHIND',
    );
  });
});

describe('[MTA-03.2] engagementDropOf', () => {
  it('[MTA-03.2] queda relativa em %', () => {
    expect(engagementDropOf(4, 2)).toBe(50);
    expect(engagementDropOf(4, 5)).toBe(-25);
    expect(engagementDropOf(0, 2)).toBeNull();
    expect(engagementDropOf(null, 2)).toBeNull();
    expect(engagementDropOf(4, null)).toBeNull();
    expect(ENGAGEMENT_DROP_MIN_POSTS).toBe(5);
  });
});

describe('[MTA-03.5] padrões e limites dos alertas', () => {
  it('[MTA-03.5] três ligados, N = 5, X = 30', () => {
    expect(ALERT_DEFAULTS).toEqual({
      noPostsEnabled: true,
      noPostsDays: 5,
      engagementDropEnabled: true,
      engagementDropPct: 30,
      goalsBehindEnabled: true,
    });
    expect(ALERT_LIMITS).toEqual({
      noPostsDays: { min: 1, max: 14 },
      engagementDropPct: { min: 10, max: 90 },
    });
  });

  it('[MTA-03.1] semana ISO local para o dedupe', () => {
    expect(isoWeekKey('2026-12-14')).toBe('2026-W51');
    expect(isoWeekKey('2026-12-20')).toBe('2026-W51');
    expect(isoWeekKey('2026-12-21')).toBe('2026-W52');
    expect(isoWeekKey('2027-01-01')).toBe('2026-W53');
    expect(isoWeekKey('2027-01-04')).toBe('2027-W01');
  });
});

describe('[MTA-01.1] GoalsBody', () => {
  const ok = (goals: unknown[], extra: object = {}) =>
    GoalsBody.safeParse({ goals, alerts: { ...alerts, ...extra } }).success;

  it('[MTA-01.1] aceita as quatro metas dentro dos limites e nenhuma', () => {
    expect(ok([])).toBe(true);
    expect(
      ok([
        { metric: 'POSTS', target: 8 },
        { metric: 'REACH', target: 100_000_000 },
        { metric: 'ENGAGEMENT_RATE', target: 3.25 },
        { metric: 'FOLLOWER_GROWTH', target: 1 },
      ]),
    ).toBe(true);
  });

  it('[MTA-01.1] recusa fora do limite, casas demais e indicador repetido', () => {
    expect(ok([{ metric: 'POSTS', target: 0 }])).toBe(false);
    expect(ok([{ metric: 'POSTS', target: 1001 }])).toBe(false);
    expect(ok([{ metric: 'POSTS', target: 2.5 }])).toBe(false);
    expect(ok([{ metric: 'ENGAGEMENT_RATE', target: 0.05 }])).toBe(false);
    expect(ok([{ metric: 'ENGAGEMENT_RATE', target: 3.125 }])).toBe(false);
    expect(ok([{ metric: 'ENGAGEMENT_RATE', target: 100.01 }])).toBe(false);
    expect(ok([{ metric: 'FOLLOWER_GROWTH', target: 1_000_001 }])).toBe(false);
    expect(
      ok([
        { metric: 'REACH', target: 10 },
        { metric: 'REACH', target: 20 },
      ]),
    ).toBe(false);
    expect(ok([{ metric: 'OTHER', target: 1 }])).toBe(false);
    expect(ok([{ metric: 'POSTS', target: 8, extra: 1 }])).toBe(false);
  });

  it('[MTA-03.5] recusa N e X fora da faixa e campo a mais', () => {
    expect(ok([], { noPostsDays: 0 })).toBe(false);
    expect(ok([], { noPostsDays: 15 })).toBe(false);
    expect(ok([], { engagementDropPct: 9 })).toBe(false);
    expect(ok([], { engagementDropPct: 91 })).toBe(false);
    expect(ok([], { noPostsDays: 1.5 })).toBe(false);
    expect(GoalsBody.safeParse({ goals: [], alerts, x: 1 }).success).toBe(false);
  });

  it('[MTA-02.2] GoalsProgressQuery: mês opcional AAAA-MM', () => {
    expect(GoalsProgressQuery.safeParse({}).success).toBe(true);
    expect(GoalsProgressQuery.safeParse({ month: '2026-11' }).success).toBe(true);
    expect(GoalsProgressQuery.safeParse({ month: '2026-13' }).success).toBe(false);
    expect(GoalsProgressQuery.safeParse({ month: '2026-11', x: '1' }).success).toBe(false);
  });
});
