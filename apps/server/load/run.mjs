/**
 * Teste de carga local das rotas de leitura (FND-NF1): `pnpm load`.
 * Pré-requisitos: `pnpm db:seed:volume` e a api rodando (de preferência `LOG_LEVEL=warn`).
 * Mede o p95 de /locations, /assets, /audit-logs e /users e sai com código 1 se algum passar de
 * LOAD_P95_MS (padrão 300). Só fala com localhost.
 *
 * Os tokens de acesso são assinados aqui com o JWT_SECRET do .env (a conta OWNER/ADMIN exige 2
 * etapas no login) e rodam entre os ADMIN "Carga" do seed de volume: o limite `authenticated`
 * (300 req/min por usuário) continua ligado e o script confere que nenhuma resposta foi 429.
 */
import { createHmac } from 'node:crypto';
import autocannon from 'autocannon';

const SEED_AGENCY_ID = '5eed0000-0000-4000-8000-000000000001';
const API_PREFIX = '/api/v1';

const baseUrl = process.env.LOAD_API_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`;
const requestsPerScenario = Number(process.env.LOAD_REQUESTS ?? 2000);
const warmupRequests = Number(process.env.LOAD_WARMUP ?? 200);
const connections = Number(process.env.LOAD_CONNECTIONS ?? 10);
const limitMs = Number(process.env.LOAD_P95_MS ?? 300);
const rateLimitPerMinute = 300; // RATE_LIMITS.authenticated

const host = new URL(baseUrl).hostname;
if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
  console.error('O teste de carga só roda contra localhost.');
  process.exit(1);
}
const secret = process.env.JWT_SECRET;
if (!secret) {
  console.error('Defina JWT_SECRET (apps/server/.env).');
  process.exit(1);
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** JWT HS256 igual ao da api: { sub, agencyId, agencyRole, scope } + iat/exp. */
function mintToken(sub) {
  const iat = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub,
    agencyId: SEED_AGENCY_ID,
    agencyRole: 'ADMIN',
    scope: 'full',
    iat,
    exp: iat + 900,
  })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

async function getJson(path, token) {
  const response = await fetch(`${baseUrl}${API_PREFIX}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`GET ${path.split('?')[0]} respondeu ${response.status}.`);
  return response.json();
}

function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/** Uma rodada: `amount` requisições; devolve os tempos de resposta (ms) e as respostas não-2xx. */
function runOnce({ amount, pathFor, tokens }) {
  return new Promise((resolve, reject) => {
    const times = [];
    const statuses = {};
    let sequence = 0;
    const instance = autocannon(
      {
        url: baseUrl,
        connections,
        amount,
        requests: [
          {
            method: 'GET',
            setupRequest: (req) => {
              const n = sequence++;
              req.path = `${API_PREFIX}${pathFor(n)}`;
              req.headers = { ...req.headers, authorization: `Bearer ${tokens[n % tokens.length]}` };
              return req;
            },
          },
        ],
      },
      (error, result) =>
        error ? reject(error) : resolve({ times, statuses, non2xx: result.non2xx, errors: result.errors }),
    );
    instance.on('response', (_client, status, _bytes, responseTime) => {
      statuses[status] = (statuses[status] ?? 0) + 1;
      times.push(responseTime);
    });
    instance.on(
      'reqError',
      (error) => (statuses[error.code ?? error.message] = (statuses[error.code ?? error.message] ?? 0) + 1),
    );
  });
}

async function main() {
  const bootstrap = mintToken('00000000-0000-4000-8000-000000000000');
  const admins = (await getJson('/users?search=Carga%20Admin&pageSize=100', bootstrap)).items;
  const locations = (await getJson('/locations?search=Carga&pageSize=100', bootstrap)).items;
  if (admins.length === 0 || locations.length === 0) {
    throw new Error('Sem dados de carga: rode `pnpm db:seed:volume`.');
  }
  const tokens = admins.map((admin) => mintToken(admin.id));
  const loc = (n) => locations[n % locations.length].id;

  const scenarios = [
    { name: 'GET /locations', pathFor: (n) => `/locations?pageSize=20&page=${(n % 3) + 1}` },
    { name: 'GET /locations?search', pathFor: () => '/locations?search=carga%201&pageSize=20' },
    {
      name: 'GET /locations/:id/assets',
      pathFor: (n) => `/locations/${loc(n)}/assets?pageSize=50&page=${(n % 20) + 1}`,
    },
    {
      name: 'GET /locations/:id/assets?search&sort=name_asc',
      pathFor: (n) => `/locations/${loc(n)}/assets?search=post-001&sort=name_asc&pageSize=50`,
    },
    {
      name: 'GET /locations/:id/assets?kind=VIDEO&sort=size_desc',
      pathFor: (n) => `/locations/${loc(n)}/assets?kind=VIDEO&sort=size_desc&pageSize=50`,
    },
    { name: 'GET /audit-logs', pathFor: (n) => `/audit-logs?pageSize=50&page=${(n % 50) + 1}` },
    {
      name: 'GET /audit-logs?locationId&action',
      pathFor: (n) => `/audit-logs?locationId=${loc(n)}&action=location.updated&pageSize=50`,
    },
    { name: 'GET /users', pathFor: (n) => `/users?pageSize=50&page=${(n % 100) + 1}` },
    { name: 'GET /users?search', pathFor: () => '/users?search=Membro%2000&pageSize=50' },
  ];

  const perToken = (scenarios.length * (requestsPerScenario + warmupRequests)) / tokens.length;
  if (perToken > rateLimitPerMinute * 0.85) {
    throw new Error(
      `${perToken.toFixed(0)} req por token no total: perto do limite de ${rateLimitPerMinute}/min. ` +
        'Aumente LOAD_ADMINS no seed de volume ou reduza LOAD_REQUESTS.',
    );
  }

  const rows = [];
  for (const scenario of scenarios) {
    await runOnce({ amount: warmupRequests, pathFor: scenario.pathFor, tokens });
    const { times, statuses, non2xx, errors } = await runOnce({
      amount: requestsPerScenario,
      pathFor: scenario.pathFor,
      tokens,
    });
    if (non2xx > 0 || errors > 0) {
      throw new Error(
        `${scenario.name}: ${non2xx} respostas não-2xx e ${errors} erros (429 invalida a medição). Respostas: ${JSON.stringify(statuses)}`,
      );
    }
    const sorted = [...times].sort((a, b) => a - b);
    rows.push({
      name: scenario.name,
      count: sorted.length,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted.at(-1),
    });
  }

  const fmt = (value) => value.toFixed(0);
  console.log(
    `\nConexões: ${connections} · requisições por rota: ${requestsPerScenario} · limite p95: ${limitMs} ms\n`,
  );
  console.log('| Rota | Requisições | p50 (ms) | p95 (ms) | p99 (ms) | máx (ms) | Resultado |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const row of rows) {
    const ok = row.p95 < limitMs;
    console.log(
      `| \`${row.name}\` | ${row.count} | ${fmt(row.p50)} | ${fmt(row.p95)} | ${fmt(row.p99)} | ${fmt(row.max)} | ${ok ? 'ok' : 'ACIMA'} |`,
    );
  }
  if (rows.some((row) => !(row.p95 < limitMs))) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Teste de carga falhou.');
  process.exit(1);
});
