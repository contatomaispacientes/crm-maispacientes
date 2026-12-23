/**
 * Exportar CSV das estatísticas (spec 07, tarefa 4): mesma base da tabela, Excel pt-BR, fórmulas
 * escapadas, limite de 10.000 linhas, acesso, isolamento e limite de uso, com Postgres e RLS reais.
 */
import { randomUUID } from 'node:crypto';
import { type MetricsOverviewResponse, parseCsv } from '@crmsociais/shared';
import { type INestApplication, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let userB: string;
let ig: string;
let fb: string;

const HOUR = 3_600_000;
const RANGE = { from: '2027-03-01', to: '2027-03-31' };
const METRIC_COLUMNS = {
  views: 'Visualizações',
  reach: 'Alcance',
  likes: 'Curtidas',
  comments: 'Comentários',
  shares: 'Compartilhamentos',
  saves: 'Salvamentos',
  engagement: 'Engajamento',
} as const;

function tokenOf(sub: string, agencyId: string) {
  return new JwtService().sign(
    { sub, agencyId, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
}

async function as(role: 'MANAGER' | 'EDITOR' | 'VIEWER' = 'MANAGER', locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = tokenOf(userId, ids.agencyA);
  const get = (path: string, query: Record<string, string | number>) =>
    request(app.getHttpServer())
      .get(`/api/v1/locations/${locationId}/metrics${path}`)
      .set('Authorization', `Bearer ${token}`)
      .query(query);
  return {
    overview: (q: Record<string, string | number> = RANGE) => get('/overview', q),
    /** Corpo cru (Buffer), para conferir o BOM. */
    csv: (q: Record<string, string | number> = RANGE) =>
      get('/posts.csv', q)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        }),
  };
}

/** Linhas do arquivo como objetos pelo cabeçalho. */
function readCsv(body: Buffer) {
  const [header, ...rows] = parseCsv(body.toString('utf8'));
  return rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i] ?? ''])));
}

/** Erro JSON de uma resposta lida como Buffer. */
const errorOf = (body: Buffer) => (JSON.parse(body.toString('utf8')) as { error: { code: string } }).error;

async function newAccount(locationId: string, platform: SocialPlatform, name = `Conta ${platform}`) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: platform === 'TIKTOK' ? 'TIKTOK' : platform === 'YOUTUBE' ? 'GOOGLE' : 'META_FACEBOOK',
      type:
        platform === 'FACEBOOK'
          ? 'FACEBOOK_PAGE'
          : platform === 'TIKTOK'
            ? 'TIKTOK_PROFILE'
            : platform === 'YOUTUBE'
              ? 'YOUTUBE_CHANNEL'
              : 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

type Metrics = Partial<Record<'views' | 'reach' | 'likes' | 'comments' | 'shares' | 'saves', number | null>>;

async function seedPublished(s: {
  accountId: string;
  publishedAt: Date;
  metrics?: Metrics | null;
  caption?: string;
  locationId?: string;
  platform?: SocialPlatform;
}) {
  const locationId = s.locationId ?? ids.locationA1;
  const post = await db.post.create({
    data: {
      locationId,
      caption: s.caption ?? 'Legenda',
      createdBy: locationId === ids.locationB1 ? userB : userId,
    },
  });
  const target = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId: s.accountId,
      platform: s.platform ?? (s.accountId === ig ? 'INSTAGRAM' : 'FACEBOOK'),
      format: 'PHOTO',
      status: 'PUBLISHED',
      runAt: s.publishedAt,
      publishedAt: s.publishedAt,
      permalink: `https://rede.example/p/${post.id}`,
      externalId: randomUUID(),
    },
  });
  if (s.metrics !== null) {
    const m = s.metrics ?? {};
    await db.postMetric.create({
      data: {
        targetId: target.id,
        locationId,
        stage: 'T24H',
        collectedAt: new Date(s.publishedAt.getTime() + 24 * HOUR),
        views: m.views ?? null,
        reach: m.reach ?? null,
        likes: m.likes ?? null,
        comments: m.comments ?? null,
        shares: m.shares ?? null,
        saves: m.saves ?? null,
      },
    });
  }
  return target.id;
}

/** `n` destinos publicados de uma vez (volume), com métricas. */
async function seedMany(n: number) {
  const postIds = Array.from({ length: n }, () => randomUUID());
  const targetIds = Array.from({ length: n }, () => randomUUID());
  const start = Date.UTC(2027, 2, 1, 12);
  await db.post.createMany({
    data: postIds.map((id, i) => ({
      id,
      locationId: ids.locationA1,
      caption: `Post ${i} com uma legenda de tamanho razoável para o arquivo`,
      createdBy: userId,
    })),
  });
  await db.postTarget.createMany({
    data: targetIds.map((id, i) => {
      const at = new Date(start + (i % 30) * 24 * HOUR + (i % 600) * 1000);
      return {
        id,
        postId: postIds[i]!,
        locationId: ids.locationA1,
        accountId: i % 2 ? fb : ig,
        platform: i % 2 ? ('FACEBOOK' as const) : ('INSTAGRAM' as const),
        format: 'PHOTO' as const,
        status: 'PUBLISHED' as const,
        runAt: at,
        publishedAt: at,
        permalink: `https://rede.example/p/${id}`,
      };
    }),
  });
  await db.postMetric.createMany({
    data: targetIds.map((targetId, i) => ({
      targetId,
      locationId: ids.locationA1,
      stage: 'T7D' as const,
      collectedAt: new Date(),
      views: i * 3,
      reach: i * 2,
      likes: i % 50,
      comments: i % 7,
      shares: i % 5,
      saves: i % 3,
    })),
  });
  // Estatísticas como em produção (autovacuum): sem elas, depois do TRUNCATE do teste anterior o
  // planejador pode estimar 1 linha e varrer `posts` inteira para cada destino.
  await db.$executeRaw`ANALYZE posts, post_targets, post_metrics`;
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  userB = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationB1 } })).userId;
  ig = await newAccount(ids.locationA1, 'INSTAGRAM', 'Dra. Alfa');
  fb = await newAccount(ids.locationA1, 'FACEBOOK', 'Página Alfa');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[REL-02] arquivo', () => {
  it('[REL-02.1][REL-02.2] colunas, data no fuso, decimais com vírgula, ausente vazio e cabeçalhos do download', async () => {
    // 23:30 de 10/03 em São Paulo = 02:30 UTC de 11/03.
    await seedPublished({
      accountId: ig,
      publishedAt: new Date('2027-03-11T02:30:00Z'),
      metrics: { views: 300, reach: 200, likes: 9, comments: 3, shares: null, saves: 1 },
      caption: `${'a'.repeat(210)}`,
    });
    await seedPublished({ accountId: fb, publishedAt: new Date('2027-03-05T15:00:00Z'), metrics: null });
    await db.location.update({ where: { id: ids.locationA1 }, data: { name: 'Clínica São José — Centro' } });
    const res = await (await as()).csv();

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="estatisticas-clinica-sao-jose-centro-2027-03-01-2027-03-31.csv"',
    );
    const body = res.body as Buffer;
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = body.toString('utf8');
    expect(text.split('\r\n')[0]).toBe(
      '﻿Data e hora;Rede;Conta;Formato;Legenda;Link;Visualizações;Alcance;Curtidas;Comentários;' +
        'Compartilhamentos;Salvamentos;Engajamento;Taxa de engajamento (%);Coleta;Categoria;Tags;Origem;Colaboradores',
    );

    const [first, second] = readCsv(body);
    expect(first).toMatchObject({
      'Data e hora': '10/03/2027 23:30',
      Rede: 'Instagram',
      Conta: 'Dra. Alfa',
      Formato: 'Foto',
      Legenda: 'a'.repeat(200),
      Visualizações: '300',
      Alcance: '200',
      Curtidas: '9',
      Comentários: '3',
      Compartilhamentos: '',
      Salvamentos: '1',
      Engajamento: '13',
      'Taxa de engajamento (%)': '6,50',
      Coleta: '11/03/2027 23:30',
    });
    expect(first!.Link).toMatch(/^https:\/\/rede\.example\/p\//);
    // Sem coleta: tudo vazio, nunca zero.
    expect(second).toMatchObject({
      Rede: 'Facebook',
      Visualizações: '',
      Alcance: '',
      Engajamento: '',
      'Taxa de engajamento (%)': '',
      Coleta: '',
    });
  });

  it('[REL-02.3] soma de cada coluna = KPI do mesmo filtro, com filtros de conta e rede', async () => {
    const next = rng(7);
    for (let i = 0; i < 40; i++) {
      const value = () => (next() < 0.2 ? null : Math.floor(next() * 500));
      await seedPublished({
        accountId: next() < 0.5 ? ig : fb,
        publishedAt: new Date(Date.UTC(2027, 2, 1 + Math.floor(next() * 31), Math.floor(next() * 24))),
        metrics:
          next() < 0.1
            ? null
            : {
                views: value(),
                reach: value(),
                likes: value(),
                comments: value(),
                shares: value(),
                saves: value(),
              },
      });
    }
    const api = await as();
    for (const query of [
      RANGE,
      { ...RANGE, accountIds: ig },
      { ...RANGE, platforms: 'FACEBOOK' },
      { from: '2027-03-10', to: '2027-03-20' },
    ]) {
      const overview = (await api.overview(query)).body as MetricsOverviewResponse;
      const rows = readCsv((await api.csv(query)).body as Buffer);
      expect(rows).toHaveLength(overview.kpis.posts.value!);
      for (const [kpi, column] of Object.entries(METRIC_COLUMNS)) {
        const cells = rows.map((row) => row[column]!).filter((cell) => cell !== '');
        const sum = cells.length === 0 ? null : cells.reduce((acc, cell) => acc + Number(cell), 0);
        expect(sum, `${JSON.stringify(query)} ${kpi}`).toBe(
          overview.kpis[kpi as keyof typeof METRIC_COLUMNS].value,
        );
      }
    }
  });

  it('[MTY-03.1][MTY-03.2] TikTok e YouTube no CSV: nome da rede, alcance vazio e taxa pelas visualizações', async () => {
    const tt = await newAccount(ids.locationA1, 'TIKTOK');
    const yt = await newAccount(ids.locationA1, 'YOUTUBE');
    await seedPublished({
      accountId: tt,
      platform: 'TIKTOK',
      publishedAt: new Date('2027-03-10T15:00:00Z'),
      metrics: { views: 2000, likes: 80, comments: 10, shares: 10 },
    });
    await seedPublished({
      accountId: yt,
      platform: 'YOUTUBE',
      publishedAt: new Date('2027-03-11T15:00:00Z'),
      metrics: { views: 0, likes: 5 },
    });
    await seedPublished({
      accountId: ig,
      publishedAt: new Date('2027-03-12T15:00:00Z'),
      metrics: { views: 900, reach: 500, likes: 25 },
    });
    const api = await as();
    const query = { ...RANGE, platforms: 'TIKTOK,YOUTUBE', sort: 'publishedAt', order: 'asc' };
    const rows = readCsv((await api.csv(query)).body as Buffer);
    expect(rows.map((r) => r['Rede'])).toEqual(['TikTok', 'YouTube']);
    expect(rows[0]).toMatchObject({
      Alcance: '',
      Visualizações: '2000',
      Engajamento: '100',
      'Taxa de engajamento (%)': '5,00',
    });
    // Sem alcance e sem visualizações: sem base, taxa vazia.
    expect(rows[1]).toMatchObject({ Alcance: '', Visualizações: '0', 'Taxa de engajamento (%)': '' });
    const all = readCsv((await api.csv({ ...RANGE, sort: 'publishedAt', order: 'asc' })).body as Buffer);
    expect(all.map((r) => r['Rede'])).toEqual(['TikTok', 'YouTube', 'Instagram']);
    expect(all[2]!['Taxa de engajamento (%)']).toBe('5,00');
  });

  it('[REL-02.5] célula de texto que começa com = + - @ tabulação ou retorno ganha o prefixo apóstrofo', async () => {
    const captions = ['=HYPERLINK("http://mal.example")', '+1+1', '-2', '@SOMA(A1)', '\tcmd', '\rcmd'];
    for (const [i, caption] of captions.entries())
      await seedPublished({ accountId: ig, publishedAt: new Date(Date.UTC(2027, 2, 2 + i, 15)), caption });
    await db.socialAccount.update({ where: { id: ig }, data: { name: '=cmd|"/c calc"!A1' } });

    const rows = readCsv((await (await as()).csv()).body as Buffer);
    expect(rows.map((row) => row.Legenda).sort()).toEqual(captions.map((c) => `'${c}`).sort());
    for (const row of rows) expect(row.Conta).toBe(`'=cmd|"/c calc"!A1`);
  });
});

describe('[REL-02.4][REL-NF2] volume', () => {
  it('[REL-NF2] 10.000 linhas saem em até 5 s', async () => {
    await seedMany(10_000);
    const api = await as();
    const t0 = performance.now();
    const res = await api.csv();
    const elapsed = performance.now() - t0;
    expect(res.status).toBe(200);
    expect(readCsv(res.body as Buffer)).toHaveLength(10_000);
    expect(elapsed).toBeLessThan(5_000);
  });

  it('[REL-02.4] 10.001 linhas → 422 EXPORT_TOO_LARGE', async () => {
    await seedMany(10_001);
    const res = await (await as()).csv();
    expect(res.status).toBe(422);
    expect(errorOf(res.body as Buffer).code).toBe('EXPORT_TOO_LARGE');
  });
});

describe('[REL-05] acesso, isolamento e limites', () => {
  it('[REL-05.1] VIEWER e EDITOR exportam (METRICS_VIEW); sem sessão → 401', async () => {
    expect((await (await as('VIEWER')).csv()).status).toBe(200);
    expect((await (await as('EDITOR')).csv()).status).toBe(200);
    const res = await request(app.getHttpServer())
      .get(`/api/v1/locations/${ids.locationA1}/metrics/posts.csv`)
      .query(RANGE);
    expect(res.status).toBe(401);
  });

  it('[REL-05.2] A não exporta B (404) e não vê linhas de B; conta de B no filtro → 404', async () => {
    const igB = await newAccount(ids.locationB1, 'INSTAGRAM');
    await seedPublished({
      accountId: igB,
      platform: 'INSTAGRAM',
      publishedAt: new Date('2027-03-10T15:00:00Z'),
      metrics: { likes: 99 },
      locationId: ids.locationB1,
    });
    const other = await (await as('VIEWER', ids.locationB1)).csv();
    expect(other.status).toBe(404);
    expect(errorOf(other.body as Buffer).code).toBe('LOCATION_NOT_FOUND');

    const api = await as();
    expect(readCsv((await api.csv()).body as Buffer)).toEqual([]);
    const filtered = await api.csv({ ...RANGE, accountIds: igB });
    expect(filtered.status).toBe(404);
    expect(errorOf(filtered.body as Buffer).code).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
  });

  it('[REL-05.3] exports: a 11ª exportação no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as();
    for (let i = 0; i < 10; i++) expect((await api.csv()).status).toBe(200);
    const res = await api.csv();
    expect(res.status).toBe(429);
    expect(errorOf(res.body as Buffer).code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // O limite é por sub-conta: as leituras comuns seguem.
    expect((await api.overview()).status).toBe(200);
  });

  it('[REL-02.1] o conteúdo do arquivo não vai para o log', async () => {
    const secret = `legenda-sigilosa-${randomUUID()}`;
    await seedPublished({ accountId: ig, publishedAt: new Date('2027-03-10T15:00:00Z'), caption: secret });
    const written: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        written.push(JSON.stringify(args));
      });
    }
    const stdout = vi.spyOn(process.stdout, 'write');
    expect((await (await as()).csv()).status).toBe(200);
    const all = [...written, ...stdout.mock.calls.map((call) => String(call[0]))].join('\n');
    expect(all).not.toContain(secret);
  });
});

/** Gerador determinístico (os casos se repetem a cada execução). */
function rng(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}
