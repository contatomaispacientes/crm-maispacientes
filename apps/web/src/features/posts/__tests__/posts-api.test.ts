import { beforeEach, describe, expect, it } from 'vitest';
import { POST_FAILURE_MESSAGES, POST_HOLD_MESSAGES, type PostDetail } from '@crmsociais/shared';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { user } from '@/test/render';
import { resetSessionForTests } from '@/lib/auth';
import { ApiError } from '@/lib/http';
import {
  failureMessage,
  holdMessage,
  inactiveAccounts,
  lockedTargets,
  postErrorMessage,
  postValidationIssues,
} from '../post-errors';
import { postsApi, postsKeys } from '../posts-api';

const LOC = '11111111-1111-4111-8111-111111111111';
const POST = '22222222-2222-4222-8222-222222222222';
const TARGET = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const OTHER_ACCOUNT = '55555555-5555-4555-8555-555555555555';
const base = `/locations/${LOC}/posts`;

const detail: PostDetail = {
  id: POST,
  status: 'SCHEDULED',
  scheduledAt: '2026-12-20T13:00:00.000Z',
  plannedAt: '2026-12-20T13:00:00.000Z',
  thumbnailAssetId: null,
  thumbnail: null,
  mediaCount: 0,
  createdBy: { id: 'u1', name: 'Ana' },
  updatedAt: '2026-12-11T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  series: null,
  queue: null,
  approvalMode: 'NONE',
  approvalStatus: 'NONE',
  version: 2,
  caption: 'Dica de saúde',
  firstComment: null,
  mediaAssetIds: [],
  targets: [],
};
const page = { items: [], page: 1, pageSize: 50, total: 0 };

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
};

beforeEach(() => {
  resetSessionForTests({ status: 'authenticated', user: user('OWNER'), token: 'tok' });
});

describe('[AGE-11.1] lista de posts', () => {
  it('[AGE-11.1] manda intervalo, filtros e página na query, com status e contas separados por vírgula', async () => {
    const { calls } = mockApi({ [`GET ${base}`]: () => json(page) });
    await expect(
      postsApi.list(LOC, {
        from: '2026-12-01',
        to: '2026-12-31',
        status: ['SCHEDULED', 'ON_HOLD'],
        accountIds: [ACCOUNT, OTHER_ACCOUNT],
        platform: 'INSTAGRAM',
        page: 2,
        pageSize: 25,
      }),
    ).resolves.toEqual(page);
    const query = Object.fromEntries(calls[0]!.query);
    expect(query).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      status: 'SCHEDULED,ON_HOLD',
      accountIds: `${ACCOUNT},${OTHER_ACCOUNT}`,
      platform: 'INSTAGRAM',
      page: '2',
      pageSize: '25',
    });
    expect(calls[0]!.token).toBe('tok');
  });

  it('[AGE-11.1] filtros vazios não vão na query', async () => {
    const { calls } = mockApi({ [`GET ${base}`]: () => json(page) });
    await postsApi.list(LOC, { status: [] });
    expect([...calls[0]!.query.keys()]).toEqual([]);
  });

  it('[AGE-11.1] chaves de cache por sub-conta e filtros; detalhe à parte', () => {
    const filters = { from: '2026-12-01', to: '2026-12-31' };
    expect(postsKeys.list(LOC, filters)).toEqual(['posts', LOC, filters]);
    expect(postsKeys.all(LOC)).toEqual(['posts', LOC]);
    // Invalidar `all` alcança todas as listas da sub-conta.
    expect(postsKeys.list(LOC, filters).slice(0, 2)).toEqual([...postsKeys.all(LOC)]);
    expect(postsKeys.detail(LOC, POST)).toEqual(['post', LOC, POST]);
  });
});

describe('[AGE-11.2] detalhe e ações', () => {
  it('[AGE-11.2] lê o detalhe do post', async () => {
    mockApi({ [`GET ${base}/${POST}`]: () => json(detail) });
    await expect(postsApi.get(LOC, POST)).resolves.toEqual(detail);
  });

  it('[AGE-11.3] post de outra sub-conta: 404 POST_NOT_FOUND com mensagem em pt-BR', async () => {
    mockApi({ [`GET ${base}/${POST}`]: () => apiError(404, 'POST_NOT_FOUND') });
    const error = await failure(postsApi.get(LOC, POST));
    expect([error.status, error.code]).toEqual([404, 'POST_NOT_FOUND']);
    expect(postErrorMessage(error)).toBe('Não encontramos este post. Ele pode ter sido apagado.');
  });

  it('[AGE-11.2] cada ação chama a rota e o método do design, com o corpo pedido', async () => {
    const { calls } = mockApi({
      [`POST ${base}`]: () => json(detail, 201),
      [`PATCH ${base}/${POST}`]: () => json(detail),
      [`POST ${base}/${POST}/schedule`]: () => json(detail),
      [`POST ${base}/${POST}/cancel`]: () => json(detail),
      [`DELETE ${base}/${POST}`]: () => new Response(null, { status: 204 }),
      [`POST ${base}/${POST}/targets/${TARGET}/retry`]: () => json(detail),
      [`POST ${base}/${POST}/targets/${TARGET}/resolve`]: () => json(detail),
    });
    const target = { accountId: ACCOUNT, format: 'PHOTO' as const };
    await postsApi.create(LOC, { caption: 'Oi', targets: [target], schedule: { now: true } });
    await postsApi.update(LOC, POST, { version: 2, caption: 'Novo' });
    await postsApi.schedule(LOC, POST, { at: '2026-12-20T10:00:00-03:00' });
    await postsApi.cancel(LOC, POST);
    await expect(postsApi.remove(LOC, POST)).resolves.toBeUndefined();
    await postsApi.retryTarget(LOC, POST, TARGET);
    await postsApi.resolveTarget(LOC, POST, TARGET, {
      action: 'RESCHEDULE',
      at: '2026-12-21T10:00:00-03:00',
    });

    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', base, { caption: 'Oi', targets: [target], schedule: { now: true } }],
      ['PATCH', `${base}/${POST}`, { version: 2, caption: 'Novo' }],
      ['POST', `${base}/${POST}/schedule`, { at: '2026-12-20T10:00:00-03:00' }],
      ['POST', `${base}/${POST}/cancel`, undefined],
      ['DELETE', `${base}/${POST}`, undefined],
      ['POST', `${base}/${POST}/targets/${TARGET}/retry`, undefined],
      [
        'POST',
        `${base}/${POST}/targets/${TARGET}/resolve`,
        { action: 'RESCHEDULE', at: '2026-12-21T10:00:00-03:00' },
      ],
    ]);
  });
});

describe('[AGE-02.2] erros com details', () => {
  it('[AGE-02.2] 422 POST_VALIDATION_FAILED traz os problemas por destino', async () => {
    const targets = [
      {
        accountId: ACCOUNT,
        targetId: TARGET,
        issues: [
          { code: 'CAPTION_TOO_LONG', field: 'caption', message: 'A legenda passa de 2.200 caracteres' },
        ],
      },
    ];
    mockApi({
      [`POST ${base}/${POST}/schedule`]: () => apiError(422, 'POST_VALIDATION_FAILED', 'Erro', { targets }),
    });
    const error = await failure(postsApi.schedule(LOC, POST, { now: true }));
    expect(postValidationIssues(error)).toEqual(targets);
    expect(postErrorMessage(error)).toBe('O post não atende às regras de alguma rede. Confira os avisos.');
    // Outro código não tem problemas por destino.
    expect(postValidationIssues(new ApiError(409, 'POST_LOCKED', 'x', { targets }))).toEqual([]);
  });

  it('[AGE-03.3] 409 ACCOUNT_NOT_ACTIVE diz quais contas reconectar', async () => {
    const accounts = [{ accountId: ACCOUNT, name: 'Clínica Sol', status: 'NEEDS_REAUTH' }];
    mockApi({
      [`POST ${base}/${POST}/schedule`]: () => apiError(409, 'ACCOUNT_NOT_ACTIVE', 'Erro', { accounts }),
    });
    const error = await failure(postsApi.schedule(LOC, POST, { now: true }));
    expect(inactiveAccounts(error)).toEqual(accounts);
  });

  it('[AGE-04.2] 409 POST_LOCKED diz quais destinos travam', async () => {
    const targets = [{ targetId: TARGET, accountId: ACCOUNT, status: 'PUBLISHING' }];
    mockApi({ [`POST ${base}/${POST}/cancel`]: () => apiError(409, 'POST_LOCKED', 'Erro', { targets }) });
    const error = await failure(postsApi.cancel(LOC, POST));
    expect(lockedTargets(error)).toEqual(targets);
    expect(postErrorMessage(error)).toBe('Parte do post já saiu para publicação e não pode mais mudar.');
  });

  it('[AGE-NF7] erro sem texto próprio cai na regra geral (limite, rede fora)', () => {
    expect(postErrorMessage(new ApiError(429, 'RATE_LIMITED', 'x'))).toBe(
      'Muitas tentativas seguidas. Aguarde um instante.',
    );
    expect(postErrorMessage(new TypeError('fetch failed'))).toBe(
      'Não foi possível falar com o servidor. Verifique a conexão e tente de novo.',
    );
  });
});

describe('[AGE-08.3] motivos em pt-BR no front', () => {
  it('[AGE-08.3] falha e retenção usam as mensagens do shared', () => {
    expect(failureMessage('PUBLISH_UNCONFIRMED')).toBe(POST_FAILURE_MESSAGES.PUBLISH_UNCONFIRMED);
    expect(failureMessage('QUOTA_EXCEEDED')).toBe(POST_FAILURE_MESSAGES.QUOTA_EXCEEDED);
    expect(holdMessage('OVERDUE')).toBe(POST_HOLD_MESSAGES.OVERDUE);
  });
});

describe('[CMP-03.1] calendário, ids, conflitos e massa', () => {
  it('[CMP-03.1] calendário e ids mandam intervalo e filtros, com listas separadas por vírgula', async () => {
    const calendar = { timezone: 'America/Sao_Paulo', items: [], truncated: false, days: [] };
    const { calls } = mockApi({
      [`GET ${base}/calendar`]: () => json(calendar),
      [`GET ${base}/ids`]: () => json({ ids: [POST], total: 1 }),
    });
    const filters = {
      from: '2026-11-29',
      to: '2027-01-09',
      status: ['SCHEDULED' as const, 'FAILED' as const],
      accountIds: [ACCOUNT, OTHER_ACCOUNT],
      platform: 'INSTAGRAM' as const,
      q: 'dica',
    };
    await expect(postsApi.calendar(LOC, filters)).resolves.toEqual(calendar);
    await expect(postsApi.ids(LOC, { status: ['SCHEDULED'] })).resolves.toEqual({ ids: [POST], total: 1 });
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      from: '2026-11-29',
      to: '2027-01-09',
      status: 'SCHEDULED,FAILED',
      accountIds: `${ACCOUNT},${OTHER_ACCOUNT}`,
      platform: 'INSTAGRAM',
      q: 'dica',
    });
    expect(Object.fromEntries(calls[1]!.query)).toEqual({ status: 'SCHEDULED' });
    expect(postsKeys.calendar(LOC, filters)).toEqual(['posts', LOC, 'calendar', filters]);
  });

  it('[CMP-02.5] conflitos mandam o horário, as contas e o post a ignorar', async () => {
    const { calls } = mockApi({ [`GET ${base}/conflicts`]: () => json([]) });
    await postsApi.conflicts(LOC, {
      at: '2026-12-20T10:00:00-03:00',
      accountIds: [ACCOUNT, OTHER_ACCOUNT],
      excludePostId: POST,
    });
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      at: '2026-12-20T10:00:00-03:00',
      accountIds: `${ACCOUNT},${OTHER_ACCOUNT}`,
      excludePostId: POST,
    });
  });

  it('[CMP-10.2] ações em massa vão no corpo do POST /posts/bulk', async () => {
    const result = { total: 1, succeeded: 1, failed: [] };
    const { calls } = mockApi({ [`POST ${base}/bulk`]: () => json(result) });
    const body = { action: 'SHIFT' as const, postIds: [POST], amount: 2, unit: 'DAYS' as const };
    await expect(postsApi.bulk(LOC, body)).resolves.toEqual(result);
    expect(calls[0]!.body).toEqual(body);
  });
});

describe('[APR-03.7] mensagens da aprovação', () => {
  it('[APR-01.2] [APR-02.2] códigos da spec 08 têm texto em pt-BR', () => {
    expect(postErrorMessage(new ApiError(409, 'APPROVAL_DISABLED', 'x'))).toBe(
      'A aprovação está desligada nesta sub-conta.',
    );
    expect(postErrorMessage(new ApiError(409, 'APPROVAL_INVALID_TRANSITION', 'x'))).toContain('Recarregue');
    expect(postErrorMessage(new ApiError(400, 'APPROVAL_COMMENT_REQUIRED', 'x'))).toBe(
      'Escreva o que precisa ser ajustado.',
    );
    expect(postErrorMessage(new ApiError(404, 'APPROVAL_LINK_NOT_FOUND', 'x'))).toBe(
      'Não encontramos este link de aprovação.',
    );
  });

  it('[APR-03.7] link inválido: mensagem única', () => {
    expect(postErrorMessage(new ApiError(404, 'APPROVAL_LINK_INVALID', 'x'))).toBe(
      'Este link não é mais válido. Peça um novo à agência.',
    );
  });

  it('[APR-05.1] destino retido aguardando aprovação', () => {
    expect(holdMessage('APPROVAL_PENDING')).toBe(POST_HOLD_MESSAGES.APPROVAL_PENDING);
  });
});
