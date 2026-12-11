/** Contrato do publisher do TikTok contra respostas em `test/fixtures/social/tiktok/publish-*`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  type PublishContext,
  type PublishMedia,
  type PublishState,
  type PublishTarget,
  ProviderRejectedError,
  PublishUncertainError,
} from './social-publisher';
import { chunkPlan, TikTokPublisher, type TikTokState } from './tiktok.publisher';

const TOKEN = 'token-do-perfil';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const MB = 1024 * 1024;
const PUBLISH_ID = 'v_pub_file~v2-1.7451234567890000001';
const UPLOAD_URL = 'https://open-upload.tiktokapis.com/video/?upload_id=67890&upload_token=FAKE';

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/tiktok');
const raw = (name: string) => readFileSync(join(FIXTURES, `${name}.json`), 'utf8');
const fixture = (name: string) => JSON.parse(raw(name));
const statuses = fixture('publish-status');
const errors = fixture('publish-errors');

type Reply = { status?: number; body?: unknown; text?: string };
interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  json: Record<string, unknown> | null;
  bytes: number;
}

/** Responde as chamadas na ordem e guarda o que foi pedido. */
const api = (...replies: Reply[]) => {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const body = init?.body;
      calls.push({
        method: init?.method ?? 'GET',
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        json: typeof body === 'string' ? JSON.parse(body) : null,
        bytes: body instanceof Uint8Array ? body.byteLength : 0,
      });
      const reply = replies[calls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      return new Response(reply.text ?? JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
  return calls;
};

const creatorInfo: Reply = { text: raw('publish-creator-info') };
const init: Reply = { body: fixture('publish-init') };
const uploaded = (last: boolean): Reply => ({ status: last ? 201 : 206, text: '' });
const status = (name: string): Reply => ({ body: statuses[name] });
// O texto cru da fixture, para o id acima de 2^53 chegar como a API manda.
const complete: Reply = { text: raw('publish-status').match(/"PUBLISH_COMPLETE": (\{[\s\S]*?\}\s*\})/)![1] };
const fail = (name: string, httpStatus = 400): Reply => ({ status: httpStatus, body: errors[name] });

const sleep = vi.fn(async () => undefined);
const publisher = new TikTokPublisher({
  pollMs: 1_000,
  maxPollMs: 4_000,
  waitTimeoutMs: 10_000,
  chunkBytes: 10 * MB,
  sleep,
  now: () => NOW,
});

const reads: Array<[number, number]> = [];
const video = (sizeBytes: number, durationMs: number | null = 30_000): PublishMedia => ({
  assetId: 'asset-1',
  kind: 'VIDEO',
  mime: 'video/mp4',
  sizeBytes,
  width: 1080,
  height: 1920,
  durationMs,
  signedUrl: async () => {
    throw new Error('o TikTok não baixa do link');
  },
  readRange: async (offset, length) => {
    reads.push([offset, length]);
    return new Uint8Array(length);
  },
  openRead: async () => {
    throw new Error('não usado');
  },
});

const target = (overrides: Partial<PublishTarget> = {}): PublishTarget => ({
  id: 'target-1',
  postId: 'post-1',
  platform: 'TIKTOK',
  format: 'VIDEO',
  caption: 'Dica de saúde #saude',
  options: { privacy: 'SELF_ONLY', allowComments: true, allowDuet: false, allowStitch: true },
  media: [video(25 * MB)],
  ...overrides,
});

const credentials = { accountId: 'acc-1', externalId: 'open-id-1', accessToken: TOKEN };

const context = (overrides: Partial<PublishTarget> = {}) => {
  const events: string[] = [];
  const saved: PublishState[] = [];
  const ctx: PublishContext = {
    credentials,
    target: target(overrides),
    state: null,
    markSendStarted: vi.fn(async () => {
      events.push('send');
    }),
    saveState: vi.fn(async (state: PublishState) => {
      events.push('state');
      saved.push(state);
    }),
  };
  return { ctx, events, saved };
};

const verifyContext = (state: TikTokState | null) => ({
  credentials,
  target: target(),
  state,
  sendStartedAt: new Date(NOW - 60_000),
});

afterEach(() => {
  vi.unstubAllGlobals();
  sleep.mockClear();
  reads.length = 0;
});

describe('[AGE-07.3] partes do upload', () => {
  it('[AGE-07.3] abaixo de 5 MB sobe inteiro; acima, partes de 10 MB e a última leva o resto', () => {
    expect(chunkPlan(3 * MB)).toMatchObject({ chunkSize: 3 * MB, count: 1 });
    expect(chunkPlan(8 * MB)).toMatchObject({ chunkSize: 8 * MB, count: 1 });
    const plan = chunkPlan(25 * MB);
    expect(plan).toMatchObject({ chunkSize: 10 * MB, count: 2 });
    expect(plan.parts).toEqual([
      { start: 0, length: 10 * MB },
      { start: 10 * MB, length: 15 * MB },
    ]);
    const big = chunkPlan(1024 * MB);
    expect(big.count).toBe(102);
    expect(big.parts.at(-1)!.length).toBeLessThan(128 * MB);
    expect(big.parts.reduce((sum, part) => sum + part.length, 0)).toBe(1024 * MB);
  });
});

describe('[AGE-07.3] publicação', () => {
  it('[AGE-07.3] caminho feliz com várias partes: publish_id gravado antes do upload e envio marcado antes da última parte', async () => {
    const { ctx, events, saved } = context({ media: [video(35 * MB)] });
    const calls = api(
      creatorInfo,
      init,
      uploaded(false),
      uploaded(false),
      uploaded(true),
      status('PROCESSING_UPLOAD'),
      status('PROCESSING_DOWNLOAD'),
      complete,
    );

    const result = await publisher.publish(ctx);

    expect(result).toEqual({
      externalId: '7451234567890123456',
      permalink: 'https://www.tiktok.com/@consultorio.teste/video/7451234567890123456',
    });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'POST https://open.tiktokapis.com/v2/post/publish/creator_info/query/',
      'POST https://open.tiktokapis.com/v2/post/publish/video/init/',
      `PUT ${UPLOAD_URL}`,
      `PUT ${UPLOAD_URL}`,
      `PUT ${UPLOAD_URL}`,
      'POST https://open.tiktokapis.com/v2/post/publish/status/fetch/',
      'POST https://open.tiktokapis.com/v2/post/publish/status/fetch/',
      'POST https://open.tiktokapis.com/v2/post/publish/status/fetch/',
    ]);
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[1]!.json).toEqual({
      post_info: {
        title: 'Dica de saúde #saude',
        privacy_level: 'SELF_ONLY',
        disable_comment: false,
        disable_duet: true,
        // A conta desligou o stitch: vale mesmo com a opção ligada no post.
        disable_stitch: true,
        brand_content_toggle: false,
        brand_organic_toggle: false,
      },
      source_info: {
        source: 'FILE_UPLOAD',
        video_size: 35 * MB,
        chunk_size: 10 * MB,
        total_chunk_count: 3,
      },
    });
    expect(calls.slice(2, 5).map((call) => call.headers['Content-Range'])).toEqual([
      `bytes 0-${10 * MB - 1}/${35 * MB}`,
      `bytes ${10 * MB}-${20 * MB - 1}/${35 * MB}`,
      `bytes ${20 * MB}-${35 * MB - 1}/${35 * MB}`,
    ]);
    expect(calls.slice(2, 5).map((call) => call.bytes)).toEqual([10 * MB, 10 * MB, 15 * MB]);
    expect(calls[2]!.headers['Content-Type']).toBe('video/mp4');
    expect(reads).toEqual([
      [0, 10 * MB],
      [10 * MB, 10 * MB],
      [20 * MB, 15 * MB],
    ]);
    expect(saved).toEqual([{ publishId: PUBLISH_ID, username: 'consultorio.teste' }]);
    // O publish_id vem antes do upload; o ponto sem volta, antes da última parte.
    expect(events).toEqual(['state', 'send']);
    const sendAt = vi.mocked(ctx.markSendStarted).mock.invocationCallOrder[0]!;
    expect(sendAt).toBeGreaterThan(vi.mocked(globalThis.fetch).mock.invocationCallOrder[3]!);
    expect(sendAt).toBeLessThan(vi.mocked(globalThis.fetch).mock.invocationCallOrder[4]!);
  });

  it('[AGE-07.5] vídeo privado sem id público: publish_id como id externo e sem link', async () => {
    const { ctx } = context({ media: [video(3 * MB)] });
    api(creatorInfo, init, uploaded(true), status('PUBLISH_COMPLETE_PRIVATE'));
    await expect(publisher.publish(ctx)).resolves.toEqual({ externalId: PUBLISH_ID, permalink: null });
  });

  it('[AGE-02.4] privacidade fora das opções da conta → VALIDATION_FAILED na preparação', async () => {
    api(creatorInfo);
    const issues = await publisher.liveIssues(
      credentials,
      target({ options: { privacy: 'PUBLIC_TO_EVERYONE' } }),
    );
    expect(issues).toEqual([expect.objectContaining({ code: 'FIELD_INVALID', field: 'options.privacy' })]);
  });

  it('[AGE-02.4] duração acima do máximo da conta aparece na preparação', async () => {
    api(creatorInfo);
    const issues = await publisher.liveIssues(credentials, target({ media: [video(10 * MB, 301_000)] }));
    expect(issues).toEqual([expect.objectContaining({ code: 'MEDIA_DURATION' })]);
  });

  it('[AGE-02.4] conta que aceita a privacidade e a duração: sem problemas', async () => {
    api(creatorInfo);
    await expect(publisher.liveIssues(credentials, target())).resolves.toEqual([]);
  });

  it('[AGE-08.3] privacidade que a conta deixou de aceitar recusa antes do init', async () => {
    const { ctx } = context({ options: { privacy: 'PUBLIC_TO_EVERYONE' } });
    const calls = api(creatorInfo);
    await expect(publisher.publish(ctx)).rejects.toMatchObject({
      kind: 'CONTENT',
      messageKey: 'PRIVACY_NOT_ALLOWED',
    });
    expect(calls).toHaveLength(1);
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
  });

  it('[AGE-08.3] falha de processamento → recusa de mídia', async () => {
    const { ctx } = context({ media: [video(3 * MB)] });
    api(creatorInfo, init, uploaded(true), status('PROCESSING_DOWNLOAD'), status('FAILED_FORMAT'));
    const error = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderRejectedError);
    expect(error).toMatchObject({ kind: 'MEDIA', messageKey: 'MEDIA_FORMAT_UNSUPPORTED' });
  });

  it('[AGE-08.3] duração recusada pela rede e motivo desconhecido também são recusa de mídia', async () => {
    api(creatorInfo, init, uploaded(true), status('FAILED_DURATION'));
    await expect(publisher.publish(context({ media: [video(3 * MB)] }).ctx)).rejects.toMatchObject({
      kind: 'MEDIA',
      messageKey: 'VIDEO_DURATION_UNSUPPORTED',
    });
    api(creatorInfo, init, uploaded(true), {
      body: { data: { status: 'FAILED', fail_reason: 'motivo_novo' }, error: { code: 'ok' } },
    });
    await expect(publisher.publish(context({ media: [video(3 * MB)] }).ctx)).rejects.toMatchObject({
      kind: 'MEDIA',
      messageKey: 'MEDIA_PROCESSING_FAILED',
    });
  });

  it('[AGE-08.3] spam no texto → recusa de conteúdo; falha interna → temporário', async () => {
    api(creatorInfo, init, uploaded(true), status('FAILED_SPAM'));
    await expect(publisher.publish(context({ media: [video(3 * MB)] }).ctx)).rejects.toMatchObject({
      kind: 'CONTENT',
      messageKey: 'SPAM_SUSPECTED',
    });
    api(creatorInfo, init, uploaded(true), status('FAILED_INTERNAL'));
    await expect(publisher.publish(context({ media: [video(3 * MB)] }).ctx)).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
  });

  it('[AGE-08.4] autorização removida durante o processamento → erro de acesso', async () => {
    api(creatorInfo, init, uploaded(true), status('FAILED_AUTH'));
    await expect(publisher.publish(context({ media: [video(3 * MB)] }).ctx)).rejects.toMatchObject({
      reason: 'TOKEN_REVOKED',
    });
  });

  it.each([
    ['privacy_level_option_mismatch', 'CONTENT', 'PRIVACY_NOT_ALLOWED'],
    ['unaudited_client_can_only_post_to_private_accounts', 'CONTENT', 'PRIVACY_NOT_ALLOWED'],
    ['spam_risk_too_many_posts', 'CONTENT', 'DAILY_LIMIT_REACHED'],
    ['spam_risk_user_banned_from_posting', 'CONTENT', 'SPAM_SUSPECTED'],
    ['invalid_param', 'CONTENT', 'VALIDATION_FAILED'],
  ])('[AGE-08.3] init recusado com %s → %s/%s, sem passar do ponto sem volta', async (code, kind, key) => {
    const { ctx } = context();
    api(creatorInfo, fail(code));
    const error = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderRejectedError);
    expect(error).toMatchObject({ kind, messageKey: key });
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
  });

  it.each([
    ['access_token_invalid', 401, 'TOKEN_REVOKED'],
    ['scope_not_authorized', 401, 'PERMISSION_REMOVED'],
  ])('[AGE-08.4] erro de acesso %s → ProviderAuthError(%s)', async (code, httpStatus, reason) => {
    api(fail(code, httpStatus));
    const error = await publisher.publish(context().ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderAuthError);
    expect(error).toMatchObject({ reason });
  });

  it('[AGE-08.1] limite de uso, cota de usuários do app e 5xx são temporários', async () => {
    api(fail('rate_limit_exceeded', 429));
    await expect(publisher.publish(context().ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
    api(creatorInfo, fail('reached_active_user_cap', 403));
    await expect(publisher.publish(context().ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
    api(creatorInfo, { status: 503, text: '' });
    await expect(publisher.publish(context().ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });

  it('[AGE-10.2] parte do meio recusada é temporária e não passa do ponto sem volta', async () => {
    const { ctx } = context();
    api(creatorInfo, init, { status: 416, text: '' });
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
  });

  it('[AGE-10.2] processamento que não termina no prazo vira temporário depois do envio (verificação decide)', async () => {
    const { ctx } = context({ media: [video(3 * MB)] });
    api(creatorInfo, init, uploaded(true), ...Array.from({ length: 6 }, () => status('PROCESSING_DOWNLOAD')));
    let now = NOW;
    const slow = new TikTokPublisher({
      pollMs: 1_000,
      maxPollMs: 4_000,
      waitTimeoutMs: 10_000,
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
    });
    const error = await slow.publish(ctx).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'TIMEOUT' });
    expect(ctx.markSendStarted).toHaveBeenCalledOnce();
  });

  it.each([
    ['access_token_invalid', 401],
    ['invalid_param', 400],
  ])(
    '[AGE-10.2] consulta de status recusada com %s depois do upload → incerto (verificação decide)',
    async (code, httpStatus) => {
      const { ctx } = context({ media: [video(3 * MB)] });
      api(creatorInfo, init, uploaded(true), fail(code, httpStatus));
      const error = await publisher.publish(ctx).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PublishUncertainError);
      expect(ctx.markSendStarted).toHaveBeenCalledOnce();
    },
  );

  it('[AGE-NF6] o token não vai na URL nem no corpo', async () => {
    const { ctx } = context({ media: [video(3 * MB)] });
    const calls = api(creatorInfo, init, uploaded(true), complete);
    await publisher.publish(ctx);
    for (const call of calls) {
      expect(call.url).not.toContain(TOKEN);
      expect(JSON.stringify(call.json ?? {})).not.toContain(TOKEN);
    }
    // O upload vai ao endereço assinado do TikTok, sem o token do perfil.
    expect(calls[2]!.headers.Authorization).toBeUndefined();
  });
});

describe('[AGE-10.2] verificação', () => {
  it('[AGE-10.2] PUBLISH_COMPLETE → PUBLISHED com id e link', async () => {
    const calls = api(complete);
    await expect(
      publisher.verify(verifyContext({ publishId: PUBLISH_ID, username: 'consultorio.teste' })),
    ).resolves.toEqual({
      status: 'PUBLISHED',
      result: {
        externalId: '7451234567890123456',
        permalink: 'https://www.tiktok.com/@consultorio.teste/video/7451234567890123456',
      },
    });
    expect(calls[0]!.json).toEqual({ publish_id: PUBLISH_ID });
  });

  it('[AGE-10.2] FAILED → NOT_PUBLISHED (é seguro repetir)', async () => {
    api(status('FAILED_INTERNAL'));
    await expect(publisher.verify(verifyContext({ publishId: PUBLISH_ID }))).resolves.toEqual({
      status: 'NOT_PUBLISHED',
    });
  });

  it.each(['PROCESSING_UPLOAD', 'PROCESSING_DOWNLOAD'])('[AGE-10.2] %s → IN_PROGRESS', async (name) => {
    api(status(name));
    await expect(publisher.verify(verifyContext({ publishId: PUBLISH_ID }))).resolves.toEqual({
      status: 'IN_PROGRESS',
    });
  });

  it('[AGE-10.2] sem publish_id → NOT_PUBLISHED, sem chamar a rede', async () => {
    const calls = api();
    await expect(publisher.verify(verifyContext(null))).resolves.toEqual({ status: 'NOT_PUBLISHED' });
    await expect(publisher.verify(verifyContext({}))).resolves.toEqual({ status: 'NOT_PUBLISHED' });
    expect(calls).toHaveLength(0);
  });

  it('[AGE-10.3] erro de acesso na consulta sobe para o serviço decidir (UNKNOWN + reconexão)', async () => {
    api(fail('access_token_invalid', 401));
    await expect(publisher.verify(verifyContext({ publishId: PUBLISH_ID }))).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
  });
});
