/** Contrato do publisher do YouTube contra respostas em `test/fixtures/social/youtube/publish-*`. */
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
} from './social-publisher';
import { YouTubePublisher, type YouTubeState } from './youtube.publisher';

const TOKEN = 'token-do-canal';
const KB256 = 256 * 1024;
const CHUNK = 4 * KB256; // 1 MB
const SESSION = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=FAKE-1';
const NEW_SESSION =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=FAKE-2';

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/youtube');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const videos = fixture('publish-video');
const errors = fixture('publish-errors');

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  json: Record<string, unknown> | null;
  bytes: number | null;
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
        bytes: body instanceof Uint8Array ? body.byteLength : null,
      });
      const reply = replies[calls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      const text = reply.body === undefined ? null : JSON.stringify(reply.body);
      return new Response(text, { status: reply.status ?? 200, headers: reply.headers });
    }),
  );
  return calls;
};

const session = (location = SESSION): Reply => ({ status: 200, headers: { Location: location } });
const partial = (lastByte?: number): Reply => ({
  status: 308,
  ...(lastByte === undefined ? {} : { headers: { Range: `bytes=0-${lastByte}` } }),
});
const done = (name = 'uploaded'): Reply => ({ status: 201, body: videos[name] });
const fail = (name: string, status: number): Reply => ({ status, body: errors[name] });

const publisher = new YouTubePublisher({ chunkBytes: CHUNK });

const reads: Array<[number, number]> = [];
const video = (sizeBytes: number): PublishMedia => ({
  assetId: 'asset-1',
  kind: 'VIDEO',
  mime: 'video/mp4',
  sizeBytes,
  width: 1920,
  height: 1080,
  durationMs: 60_000,
  signedUrl: async () => {
    throw new Error('o YouTube não baixa do link');
  },
  readRange: async (offset, length) => {
    reads.push([offset, length]);
    return new Uint8Array(length);
  },
  openRead: async () => {
    throw new Error('não usado');
  },
});

const OPTIONS = {
  title: 'Consulta de rotina',
  privacy: 'PUBLIC',
  madeForKids: false,
  tags: ['saude', 'check up'],
};
const SIZE = 2 * CHUNK + 1000;

const target = (overrides: Partial<PublishTarget> = {}): PublishTarget => ({
  id: 'target-1',
  postId: 'post-1',
  platform: 'YOUTUBE',
  format: 'VIDEO',
  caption: 'Dica de saúde',
  options: OPTIONS,
  media: [video(SIZE)],
  ...overrides,
});

const credentials = { accountId: 'acc-1', externalId: 'UC-canal-de-teste', accessToken: TOKEN };

const context = (overrides: Partial<PublishTarget> = {}, state: YouTubeState | null = null) => {
  const events: string[] = [];
  const saved: PublishState[] = [];
  const ctx: PublishContext = {
    credentials,
    target: target(overrides),
    state,
    markSendStarted: vi.fn(async () => {
      events.push('send');
    }),
    saveState: vi.fn(async (next: PublishState) => {
      events.push('state');
      saved.push(next);
    }),
  };
  return { ctx, events, saved };
};

const verifyContext = (state: YouTubeState | null) => ({
  credentials,
  target: target(),
  state,
  sendStartedAt: new Date('2026-12-11T12:00:00Z'),
});

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderRejectedError);
  return error as ProviderRejectedError;
};

afterEach(() => {
  vi.unstubAllGlobals();
  reads.length = 0;
});

/** Estado que a primeira tentativa (sem edição depois) teria gravado. */
const firstAttemptState = async (overrides: Partial<PublishTarget> = {}): Promise<YouTubeState> => {
  api(session(), partial(CHUNK - 1), partial(2 * CHUNK - 1), done());
  const { ctx, saved } = context(overrides);
  await publisher.publish(ctx);
  vi.unstubAllGlobals();
  reads.length = 0;
  return saved[0] as YouTubeState;
};

describe('[AGE-07.4] publicação no YouTube', () => {
  it('[AGE-07.4] abre a sessão com título, descrição, privacidade e "feito para crianças"', async () => {
    const calls = api(session(), partial(CHUNK - 1), partial(2 * CHUNK - 1), done());
    const { ctx } = context();
    await publisher.publish(ctx);

    const open = calls[0]!;
    expect(open.method).toBe('POST');
    const url = new URL(open.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://www.googleapis.com/upload/youtube/v3/videos');
    expect(url.searchParams.get('uploadType')).toBe('resumable');
    expect(url.searchParams.get('part')).toBe('snippet,status');
    expect(open.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(open.headers['X-Upload-Content-Length']).toBe(String(SIZE));
    expect(open.headers['X-Upload-Content-Type']).toBe('video/mp4');
    expect(open.json).toEqual({
      snippet: { title: 'Consulta de rotina', description: 'Dica de saúde', tags: ['saude', 'check up'] },
      status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
    });
  });

  it('[AGE-07.4] sobe em partes múltiplas de 256 KB lidas do storage e guarda id e link', async () => {
    const calls = api(session(), partial(CHUNK - 1), partial(2 * CHUNK - 1), done());
    const { ctx, events, saved } = context();
    const result = await publisher.publish(ctx);

    expect(result).toEqual({
      externalId: 'dQw4w9WgXcQ',
      permalink: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    const parts = calls.slice(1);
    expect(parts.map((c) => [c.method, c.url, c.headers['Content-Range'], c.bytes])).toEqual([
      ['PUT', SESSION, `bytes 0-${CHUNK - 1}/${SIZE}`, CHUNK],
      ['PUT', SESSION, `bytes ${CHUNK}-${2 * CHUNK - 1}/${SIZE}`, CHUNK],
      ['PUT', SESSION, `bytes ${2 * CHUNK}-${SIZE - 1}/${SIZE}`, 1000],
    ]);
    expect(reads).toEqual([
      [0, CHUNK],
      [CHUNK, CHUNK],
      [2 * CHUNK, 1000],
    ]);
    // A sessão é gravada antes da primeira parte; o ponto sem volta vem antes da última.
    expect(saved).toEqual([{ uploadUrl: SESSION, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(events).toEqual(['state', 'send']);
  });

  it('[AGE-07.4] vídeo menor que uma parte sobe numa chamada; privacidade e crianças vão como pedidos', async () => {
    const calls = api(session(), done());
    const { ctx } = context({
      media: [video(5000)],
      options: { title: ' Short ', privacy: 'UNLISTED', madeForKids: true },
    });
    await publisher.publish(ctx);
    expect(calls[0]!.json).toEqual({
      snippet: { title: 'Short', description: 'Dica de saúde' },
      status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: true },
    });
    expect(calls[1]!.headers['Content-Range']).toBe('bytes 0-4999/5000');
  });

  it('[AGE-07.4] 308 com menos bytes do que o enviado reenvia a partir do Range', async () => {
    const calls = api(session(), partial(KB256 - 1), partial(2 * CHUNK - 1), done());
    const { ctx } = context();
    await publisher.publish(ctx);
    expect(calls.slice(1).map((c) => c.headers['Content-Range'])).toEqual([
      `bytes 0-${CHUNK - 1}/${SIZE}`,
      `bytes ${KB256}-${KB256 + CHUNK - 1}/${SIZE}`,
      `bytes ${2 * CHUNK}-${SIZE - 1}/${SIZE}`,
    ]);
  });

  it('[AGE-07.4] tamanho de parte fora do múltiplo de 256 KB é arredondado para baixo', async () => {
    const calls = api(session(), partial(KB256 - 1), done());
    await new YouTubePublisher({ chunkBytes: KB256 + 1000 }).publish(
      context({ media: [video(KB256 + 10)] }).ctx,
    );
    expect(calls[1]!.bytes).toBe(KB256);
  });

  it('[AGE-07.4] opções incompletas recusam sem chamar a rede', async () => {
    const calls = api();
    const error = await rejection(
      publisher.publish(context({ options: { title: 'x', privacy: 'PUBLIC' } }).ctx),
    );
    expect(error.messageKey).toBe('VALIDATION_FAILED');
    expect(calls).toHaveLength(0);
  });
});

describe('[AGE-10.2] retomada da sessão numa nova tentativa', () => {
  it('[AGE-10.2] sessão incompleta: retoma do byte seguinte ao Range, sem abrir outra', async () => {
    const state = await firstAttemptState();
    const calls = api(partial(CHUNK - 1), partial(2 * CHUNK - 1), done());
    const { ctx, saved } = context({}, state);
    const result = await publisher.publish(ctx);
    expect(result.externalId).toBe('dQw4w9WgXcQ');
    expect(calls[0]!.headers['Content-Range']).toBe(`bytes */${SIZE}`);
    expect(calls[0]!.bytes).toBe(0);
    expect(calls.slice(1).map((c) => c.headers['Content-Range'])).toEqual([
      `bytes ${CHUNK}-${2 * CHUNK - 1}/${SIZE}`,
      `bytes ${2 * CHUNK}-${SIZE - 1}/${SIZE}`,
    ]);
    expect(saved).toEqual([]);
  });

  it('[AGE-10.2] sessão sem Range (nada chegou) recomeça do zero na mesma sessão', async () => {
    const state = await firstAttemptState();
    const calls = api(partial(), partial(CHUNK - 1), partial(2 * CHUNK - 1), done());
    await publisher.publish(context({}, state).ctx);
    expect(calls[1]!.url).toBe(SESSION);
    expect(calls[1]!.headers['Content-Range']).toBe(`bytes 0-${CHUNK - 1}/${SIZE}`);
  });

  it('[AGE-10.2] upload já completo: devolve o vídeo sem enviar de novo (não duplica)', async () => {
    const calls = api(done());
    const { ctx, events } = context({}, { uploadUrl: SESSION });
    await expect(publisher.publish(ctx)).resolves.toEqual({
      externalId: 'dQw4w9WgXcQ',
      permalink: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    expect(calls).toHaveLength(1);
    expect(events).toEqual([]);
  });

  it('[AGE-10.2] sessão vencida (404): abre outra e grava a nova antes de enviar', async () => {
    const calls = api(
      { status: 404 },
      session(NEW_SESSION),
      partial(CHUNK - 1),
      partial(2 * CHUNK - 1),
      done(),
    );
    const { ctx, saved } = context({}, { uploadUrl: SESSION });
    await publisher.publish(ctx);
    expect(calls[1]!.method).toBe('POST');
    expect(saved).toMatchObject([{ uploadUrl: NEW_SESSION }]);
    expect(calls[2]!.url).toBe(NEW_SESSION);
  });

  it('[AGE-10.2] sessão que vence no meio do upload: abre outra e recomeça (nada foi criado na vencida)', async () => {
    const calls = api(session(), { status: 404 }, session(NEW_SESSION), done());
    const { ctx, saved } = context({ media: [video(5000)] });
    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: 'dQw4w9WgXcQ' });
    expect(calls.map((c) => [c.method, c.url.split('&upload_id=')[1] ?? 'open'])).toEqual([
      ['POST', 'open'],
      ['PUT', 'FAKE-1'],
      ['POST', 'open'],
      ['PUT', 'FAKE-2'],
    ]);
    expect(saved.map((state) => state.uploadUrl)).toEqual([SESSION, NEW_SESSION]);
    // O ponto sem volta é marcado uma vez só.
    expect(ctx.markSendStarted).toHaveBeenCalledTimes(1);
  });

  it('[AGE-10.2] segunda sessão vencida na mesma tentativa vira erro temporário', async () => {
    api(session(), { status: 404 }, session(NEW_SESSION), { status: 404 });
    await expect(publisher.publish(context({ media: [video(5000)] }).ctx)).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
  });

  it('[AGE-04.3] post editado depois da tentativa: a sessão antiga não é retomada', async () => {
    const state = await firstAttemptState();
    const calls = api(
      partial(CHUNK - 1),
      session(NEW_SESSION),
      partial(CHUNK - 1),
      partial(2 * CHUNK - 1),
      done(),
    );
    const { ctx, saved } = context({ options: { ...OPTIONS, privacy: 'PRIVATE' } }, state);
    await publisher.publish(ctx);
    expect(calls[1]!.json).toMatchObject({ status: { privacyStatus: 'private' } });
    expect(calls[2]!).toMatchObject({
      url: NEW_SESSION,
      headers: { 'Content-Range': `bytes 0-${CHUNK - 1}/${SIZE}` },
    });
    expect(saved[0]!.fingerprint).not.toBe(state.fingerprint);
  });

  it('[AGE-04.3] post editado, mas a sessão antiga já terminou: o vídeo saiu e é ele que vale', async () => {
    const state = await firstAttemptState();
    const calls = api(done());
    await expect(
      publisher.publish(context({ options: { ...OPTIONS, title: 'Outro' } }, state).ctx),
    ).resolves.toMatchObject({ externalId: 'dQw4w9WgXcQ' });
    expect(calls).toHaveLength(1);
  });

  it('[AGE-10.2] 308 dizendo que tudo chegou: consulta a sessão em vez de mandar parte vazia', async () => {
    const calls = api(session(), partial(4999), done());
    const { ctx } = context({ media: [video(5000)] });
    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: 'dQw4w9WgXcQ' });
    expect(calls[2]!.headers['Content-Range']).toBe('bytes */5000');
    expect(calls[2]!.bytes).toBe(0);
    expect(ctx.markSendStarted).toHaveBeenCalledTimes(1);
  });

  it('[AGE-10.2] 308 sem avanço repetido desiste da tentativa', async () => {
    api(session(), partial(), partial(), partial());
    await expect(publisher.publish(context().ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });
});

describe('[AGE-10.2] verificação antes de repetir', () => {
  it('[AGE-10.2] sem sessão gravada: nada foi enviado', async () => {
    const calls = api();
    await expect(publisher.verify(verifyContext(null))).resolves.toEqual({ status: 'NOT_PUBLISHED' });
    expect(calls).toHaveLength(0);
  });

  it('[AGE-10.2] sessão completa: publicado, com id e link', async () => {
    const calls = api(done());
    await expect(publisher.verify(verifyContext({ uploadUrl: SESSION }))).resolves.toEqual({
      status: 'PUBLISHED',
      result: { externalId: 'dQw4w9WgXcQ', permalink: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    });
    expect(calls[0]!).toMatchObject({ method: 'PUT', url: SESSION });
    expect(calls[0]!.headers['Content-Range']).toBe(`bytes */${SIZE}`);
  });

  it('[AGE-10.2] sessão incompleta: a nova tentativa retoma (seguro repetir)', async () => {
    api(partial(CHUNK - 1));
    await expect(publisher.verify(verifyContext({ uploadUrl: SESSION }))).resolves.toEqual({
      status: 'NOT_PUBLISHED',
    });
  });

  it('[AGE-10.3] sessão vencida sem o id do vídeo: não há como confirmar', async () => {
    api({ status: 404 });
    await expect(publisher.verify(verifyContext({ uploadUrl: SESSION }))).resolves.toEqual({
      status: 'UNKNOWN',
    });
  });

  it('[AGE-10.2] vídeo recusado na chegada: a nova tentativa registra o motivo', async () => {
    api(done('rejected'));
    await expect(publisher.verify(verifyContext({ uploadUrl: SESSION }))).resolves.toEqual({
      status: 'NOT_PUBLISHED',
    });
    api(done('rejected'));
    const error = await rejection(publisher.publish(context({}, { uploadUrl: SESSION }).ctx));
    expect(error.messageKey).toBe('DUPLICATE_CONTENT');
  });
});

describe('[AGE-08.3] mapa de erros', () => {
  it('[AGE-NF5] cota esgotada (quotaExceeded) é temporária', async () => {
    api(fail('quotaExceeded', 403));
    const error = await publisher.publish(context().ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderTemporaryError);
    expect((error as ProviderTemporaryError).kind).toBe('RATE_LIMITED');
  });

  it('[AGE-08.4] erros de acesso viram ProviderAuthError com o motivo', async () => {
    const cases: Array<[string, number, string]> = [
      ['insufficientPermissions', 403, 'PERMISSION_REMOVED'],
      ['forbidden', 403, 'AUTH_ERROR'],
      ['youtubeSignupRequired', 401, 'ACCOUNT_UNAVAILABLE'],
    ];
    for (const [name, status, reason] of cases) {
      api(fail(name, status));
      const error = await publisher.publish(context().ctx).catch((e: unknown) => e);
      expect(error, name).toBeInstanceOf(ProviderAuthError);
      expect((error as ProviderAuthError).reason, name).toBe(reason);
    }
  });

  it('[AGE-08.3] 401 sem motivo de canal é temporário (a renovação decide)', async () => {
    api(fail('authError', 401));
    await expect(publisher.publish(context().ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });

  it('[AGE-08.3] recusas de conteúdo com a mensagem do shared', async () => {
    const cases: Array<[string, string, string]> = [
      ['uploadLimitExceeded', 'CONTENT', 'DAILY_LIMIT_REACHED'],
      ['invalidTitle', 'CONTENT', 'VALIDATION_FAILED'],
      ['invalidDescription', 'CONTENT', 'CAPTION_REJECTED'],
      ['badRequest', 'CONTENT', 'VALIDATION_FAILED'],
    ];
    for (const [name, kind, key] of cases) {
      api(fail(name, 400));
      const error = await rejection(publisher.publish(context().ctx));
      expect([error.kind, error.messageKey], name).toEqual([kind, key]);
    }
  });

  it('[AGE-08.3] vídeo recusado ou com falha na resposta do upload', async () => {
    api(session(), done('rejected'));
    const duplicate = await rejection(publisher.publish(context({ media: [video(5000)] }).ctx));
    expect([duplicate.kind, duplicate.messageKey]).toEqual(['CONTENT', 'DUPLICATE_CONTENT']);

    api(session(), done('failed'));
    const codec = await rejection(publisher.publish(context({ media: [video(5000)] }).ctx));
    expect([codec.kind, codec.messageKey]).toEqual(['MEDIA', 'MEDIA_FORMAT_UNSUPPORTED']);
  });

  it('[AGE-08.3] 5xx na última parte é temporário (depois do ponto sem volta, vira verificação)', async () => {
    api(session(), { status: 503 });
    const { ctx, events } = context({ media: [video(5000)] });
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
    expect(events).toEqual(['state', 'send']);
  });

  it('[AGE-NF6] sessão sem Location do Google é resposta inválida (o token não vai a outro host)', async () => {
    for (const reply of [
      { status: 200 },
      session('http://www.googleapis.com/upload'),
      session('https://googleapis.com.evil.example/upload'),
    ]) {
      const calls = api(reply);
      await expect(publisher.publish(context().ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
      expect(calls).toHaveLength(1);
    }
  });
});
