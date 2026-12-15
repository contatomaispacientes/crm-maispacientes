import { describe, expect, it } from 'vitest';
import {
  deltaPct,
  dueMetricStage,
  engagementBaseOf,
  engagementOf,
  engagementRateOf,
  KPI_LABELS,
  KPI_TOOLTIPS,
  KPIS,
  METRIC_ALERTS,
  METRIC_NETWORK_DAY_LABEL,
  METRIC_PLATFORMS,
  METRIC_STAGE_GONE_LABEL,
  METRIC_SYNC_MESSAGES,
  metricRetryDelayMin,
} from './metrics.js';
import { can } from './permissions.js';
import { RATE_LIMITS } from './rate-limits.js';
import { MetricsFilter, MetricsPostsQuery } from './schemas/metrics.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('[MET-04.1] filtro das métricas', () => {
  it('[MET-04.1] aceita período, contas e redes (lista por vírgula ou array)', () => {
    const parsed = MetricsFilter.parse({
      from: '2026-11-01',
      to: '2026-11-30',
      accountIds: `${A},${B}`,
      platforms: ['INSTAGRAM'],
    });
    expect(parsed.accountIds).toEqual([A, B]);
    expect(parsed.platforms).toEqual(['INSTAGRAM']);
  });

  it('[MET-04.1] 93 dias inclusivos passam; 94 são recusados', () => {
    expect(MetricsFilter.safeParse({ from: '2026-01-01', to: '2026-04-03' }).success).toBe(true);
    expect(MetricsFilter.safeParse({ from: '2026-01-01', to: '2026-04-04' }).success).toBe(false);
  });

  it('[MET-04.1] período invertido, chave desconhecida, rede fora das quatro e conta repetida são recusados', () => {
    expect(MetricsFilter.safeParse({ from: '2026-02-02', to: '2026-02-01' }).success).toBe(false);
    expect(MetricsFilter.safeParse({ from: '2026-02-01', to: '2026-02-02', x: 1 }).success).toBe(false);
    expect(
      MetricsFilter.safeParse({ from: '2026-02-01', to: '2026-02-02', platforms: 'LINKEDIN' }).success,
    ).toBe(false);
    expect(
      MetricsFilter.safeParse({ from: '2026-02-01', to: '2026-02-02', platforms: 'TIKTOK,TIKTOK' }).success,
    ).toBe(false);
    expect(
      MetricsFilter.safeParse({ from: '2026-02-01', to: '2026-02-02', accountIds: `${A},${A}` }).success,
    ).toBe(false);
    expect(
      MetricsFilter.safeParse({ from: '2026-02-01', to: '2026-02-02', accountIds: Array(26).fill(A) })
        .success,
    ).toBe(false);
  });
});

describe('[MET-06.2] consulta da tabela de posts', () => {
  const base = { from: '2026-11-01', to: '2026-11-30' };
  it('[MET-06.2] padrões: data desc, página 1, 20 por página', () => {
    expect(MetricsPostsQuery.parse(base)).toMatchObject({
      sort: 'publishedAt',
      order: 'desc',
      page: 1,
      pageSize: 20,
    });
  });
  it('[MET-06.2] ordenação só da lista fechada e página de até 100', () => {
    expect(MetricsPostsQuery.safeParse({ ...base, sort: 'engagementRate', pageSize: '100' }).success).toBe(
      true,
    );
    expect(MetricsPostsQuery.safeParse({ ...base, sort: 'caption' }).success).toBe(false);
    expect(MetricsPostsQuery.safeParse({ ...base, sort: 'reach; drop table posts' }).success).toBe(false);
    expect(MetricsPostsQuery.safeParse({ ...base, pageSize: 101 }).success).toBe(false);
    expect(MetricsPostsQuery.safeParse({ ...base, order: 'up' }).success).toBe(false);
  });
});

describe('[MET-04.3] fórmulas e comparação', () => {
  it('[MET-04.3] engajamento soma as quatro; nulos contam 0; os quatro nulos → nulo', () => {
    expect(engagementOf({ likes: 10, comments: 2, shares: 1, saves: 3 })).toBe(16);
    expect(engagementOf({ likes: 10, comments: null, shares: 1, saves: null })).toBe(11);
    expect(engagementOf({ likes: null, comments: null, shares: null, saves: null })).toBeNull();
  });

  it('[MET-04.3] taxa = engajamento ÷ alcance; sem alcance positivo → nulo', () => {
    expect(engagementRateOf(5, 100)).toBe(0.05);
    expect(engagementRateOf(5, 0)).toBeNull();
    expect(engagementRateOf(5, null)).toBeNull();
    expect(engagementRateOf(null, 100)).toBeNull();
  });

  it('[MTY-03.2] base do engajamento: alcance positivo; senão visualizações positivas; senão nulo', () => {
    expect(engagementBaseOf(200, 1000)).toBe(200);
    expect(engagementBaseOf(null, 1000)).toBe(1000);
    expect(engagementBaseOf(0, 1000)).toBe(1000);
    expect(engagementBaseOf(0, 0)).toBeNull();
    expect(engagementBaseOf(null, null)).toBeNull();
    expect(engagementBaseOf(null, 0)).toBeNull();
  });

  it('[MTY-03.2] taxa usa a base: TikTok e YouTube (sem alcance) dividem pelas visualizações', () => {
    expect(engagementRateOf(50, engagementBaseOf(null, 1000))).toBe(0.05);
    expect(engagementRateOf(50, engagementBaseOf(500, 1000))).toBe(0.1);
    expect(engagementRateOf(50, engagementBaseOf(null, null))).toBeNull();
    expect(KPI_TOOLTIPS.engagementRate).toBe(
      'Engajamento ÷ alcance (ou ÷ visualizações, nas redes que não informam alcance)',
    );
  });

  it('[MET-04.3] variação % contra o anterior; base 0 ou nula → nulo ("—")', () => {
    expect(deltaPct(150, 100)).toBe(50);
    expect(deltaPct(50, 100)).toBe(-50);
    expect(deltaPct(10, 0)).toBeNull();
    expect(deltaPct(10, null)).toBeNull();
    expect(deltaPct(null, 10)).toBeNull();
  });

  it('[MET-04.3] todo KPI tem rótulo pt-BR', () => {
    expect(Object.keys(KPI_LABELS).sort()).toEqual([...KPIS].sort());
  });
});

describe('[MET-01.1] marcos e escada de espera', () => {
  const pub = new Date('2026-12-01T12:00:00Z');
  const at = (ms: number) => new Date(pub.getTime() + ms);
  const MIN = 60_000;
  it('[MET-01.1] 59 min não; 60 min é T1H; depois de T1H coletado, 24 h é T24H', () => {
    expect(dueMetricStage(pub, at(59 * MIN), null)).toBeNull();
    expect(dueMetricStage(pub, at(60 * MIN), null)).toBe('T1H');
    expect(dueMetricStage(pub, at(23 * 60 * MIN), 'T1H')).toBeNull();
    expect(dueMetricStage(pub, at(24 * 60 * MIN), 'T1H')).toBe('T24H');
    expect(dueMetricStage(pub, at(7 * 24 * 60 * MIN), 'T7D')).toBeNull();
  });
  it('[MET-01.3] atraso coleta só o marco mais recente; nada depois de 8 dias', () => {
    expect(dueMetricStage(pub, at(7 * 24 * 60 * MIN + 1), null)).toBe('T7D');
    expect(dueMetricStage(pub, at(8 * 24 * 60 * MIN + 1), null)).toBeNull();
  });
  it('[MET-01.4] espera 15, 30, 60, 120 min; a 5ª falha esgota', () => {
    expect([1, 2, 3, 4, 5].map(metricRetryDelayMin)).toEqual([15, 30, 60, 120, null]);
  });
});

describe('[MET-03.2] mensagens de frescor', () => {
  it('[MET-03.2] todo alerta tem mensagem pt-BR', () => {
    for (const alert of METRIC_ALERTS) expect(METRIC_SYNC_MESSAGES[alert].length).toBeGreaterThan(0);
  });
});

describe('[MET-08.1] [MET-08.3] acesso e limite', () => {
  it('[MET-08.1] METRICS_VIEW: todos os papéis da sub-conta; MEMBER sem vínculo não', () => {
    for (const locationRole of ['MANAGER', 'EDITOR', 'VIEWER'] as const) {
      expect(can({ agencyRole: 'MEMBER', locationRole }, 'METRICS_VIEW')).toBe(true);
    }
    expect(can({ agencyRole: 'OWNER' }, 'METRICS_VIEW')).toBe(true);
    expect(can({ agencyRole: 'MEMBER' }, 'METRICS_VIEW')).toBe(false);
  });
  it('[MET-08.3] metrics_read: 120 leituras por minuto por usuário e sub-conta', () => {
    expect(RATE_LIMITS.metrics_read).toEqual({ limit: 120, ttlMs: 60_000, key: 'user+location' });
  });
});

describe('[MTY-03.1] quatro redes nas métricas', () => {
  it('[MTY-03.1] METRIC_PLATFORMS traz Instagram, Facebook, TikTok e YouTube', () => {
    expect([...METRIC_PLATFORMS]).toEqual(['INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE']);
  });

  it('[MTY-03.1] filtro aceita TikTok e YouTube', () => {
    const parsed = MetricsFilter.parse({ from: '2026-02-01', to: '2026-02-02', platforms: 'TIKTOK,YOUTUBE' });
    expect(parsed.platforms).toEqual(['TIKTOK', 'YOUTUBE']);
  });

  it('[MTY-01.4] rótulos de destino sem métricas e do dia da rede', () => {
    expect(METRIC_STAGE_GONE_LABEL).toBe('Sem métricas na rede');
    expect(METRIC_NETWORK_DAY_LABEL).toBe('Dia da rede (horário do Pacífico)');
  });
});
