/** Contrato do publisher do Instagram contra respostas em `test/fixtures/social/instagram/publish-*`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PostFormat } from '@crmsociais/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appSecretProof } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import { COLLAB_MESSAGES, POST_FAILURE_MESSAGES } from '@crmsociais/shared';
import { InstagramPublisher, type InstagramState } from './instagram.publisher';
import {
  type CommentContext,
  CommentRejectedError,
  type CommentVerifyContext,
  type PublishContext,
  type PublishMedia,
  type PublishState,
  ProviderRejectedError,
} from './social-publisher';

const SECRET = 'segredo-do-app';
const TOKEN = 'token-da-pagina';
const IG_USER = '17841400000000001';
const CONTAINER = '17889455560051444';
const MEDIA_ID = '17920238422030506';
const NOW = Date.parse('2026-12-11T12:00:00Z');

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/instagram');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const statuses = fixture('publish-status');
const errors = fixture('publish-errors');

type Reply = { status?: number; body: unknown };
interface Call {
  method: string;
  url: URL;
  form: URLSearchParams;
}

/** Responde as chamadas na ordem e guarda o que foi pedido. */
const graph = (...replies: Reply[]) => {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: new URL(input),
        form: new URLSearchParams(init?.body ? String(init.body) : ''),
      });
      const reply = replies[calls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
  return calls;
};

const ok = (name: string): Reply => ({ body: fixture(name) });
const status = (name: keyof typeof statuses & string): Reply => ({ body: statuses[name] });
const created = (id: string): Reply => ({ body: { id } });
const fail = (name: string, httpStatus = 400): Reply => ({ status: httpStatus, body: errors[name] });

const sleep = vi.fn(async () => undefined);
const publisher = new InstagramPublisher(
  { appId: '111', appSecret: SECRET, configId: '' },
  { pollMs: 1_000, maxPollMs: 4_000, waitTimeoutMs: 10_000, sleep, now: () => NOW },
);

const image = (id: string): PublishMedia => ({
  assetId: id,
  kind: 'IMAGE',
  mime: 'image/jpeg',
  sizeBytes: 1000,
  width: 1080,
  height: 1080,
  durationMs: null,
  signedUrl: async () => `https://storage.exemplo.test/${id}?assinado`,
  readRange: async () => new Uint8Array(),
  openRead: async () => {
    throw new Error('não usado');
  },
});
const video = (id: string): PublishMedia => ({ ...image(id), kind: 'VIDEO', mime: 'video/mp4' });

const context = (format: PostFormat, media: PublishMedia[], state: PublishState | null = null) => {
  const saved: PublishState[] = [];
  const order: string[] = [];
  const ctx: PublishContext = {
    credentials: { accountId: 'acc-1', externalId: IG_USER, accessToken: TOKEN },
    target: {
      id: 't-1',
      postId: 'p-1',
      platform: 'INSTAGRAM',
      format,
      caption: 'Legenda do post',
      options: {},
      media,
    },
    state,
    markSendStarted: vi.fn(async () => {
      order.push('send');
    }),
    saveState: vi.fn(async (next: PublishState) => {
      order.push('save');
      saved.push(next);
    }),
  };
  return { ctx, saved, order };
};

const path = (call: Call) => call.url.pathname.replace(/^\/v\d+\.\d+\//, '');

afterEach(() => {
  vi.unstubAllGlobals();
  sleep.mockClear();
});

describe('InstagramPublisher.publish', () => {
  it('[AGE-07.1][AGE-07.5][AGE-07.6] foto: container com link assinado, FINISHED, media_publish, id e link', async () => {
    const calls = graph(
      ok('publish-container'),
      status('finished'),
      ok('publish-media'),
      ok('publish-permalink'),
    );
    const { ctx, saved, order } = context('PHOTO', [image('a1')]);

    const result = await publisher.publish(ctx);

    expect(result).toEqual({ externalId: MEDIA_ID, permalink: 'https://www.instagram.com/p/C0exemplo1/' });
    expect(calls.map((c) => `${c.method} ${path(c)}`)).toEqual([
      `POST ${IG_USER}/media`,
      `GET ${CONTAINER}`,
      `POST ${IG_USER}/media_publish`,
      `GET ${MEDIA_ID}`,
    ]);
    const create = calls[0]!;
    expect(create.form.get('image_url')).toBe('https://storage.exemplo.test/a1?assinado');
    expect(create.form.get('caption')).toBe('Legenda do post');
    expect(create.form.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
    // O token vai no corpo do POST, nunca na URL.
    expect(create.url.search).toBe('');
    expect(calls[2]!.form.get('creation_id')).toBe(CONTAINER);
    // O container é gravado antes do ponto sem volta; o id da mídia logo depois.
    expect(order).toEqual(['save', 'send', 'save']);
    expect(saved[1]).toMatchObject({ containerId: CONTAINER, mediaId: MEDIA_ID });
  });

  it('[AGE-07.1] carrossel: filhos (imagem e vídeo) e pai com a legenda', async () => {
    const calls = graph(
      created('child-1'),
      created('child-2'),
      status('finished'),
      status('inProgress'),
      status('finished'),
      created(CONTAINER),
      status('finished'),
      ok('publish-media'),
      ok('publish-permalink'),
    );
    const { ctx, saved } = context('CAROUSEL', [image('a1'), video('v1')]);

    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: MEDIA_ID });

    expect(calls[0]!.form.get('is_carousel_item')).toBe('true');
    expect(calls[0]!.form.get('image_url')).toContain('/a1');
    expect(calls[0]!.form.has('caption')).toBe(false);
    expect(calls[1]!.form.get('media_type')).toBe('VIDEO');
    expect(calls[1]!.form.get('video_url')).toContain('/v1');
    const parent = calls[5]!.form;
    expect(parent.get('media_type')).toBe('CAROUSEL');
    expect(parent.get('children')).toBe('child-1,child-2');
    expect(parent.get('caption')).toBe('Legenda do post');
    expect(saved[0]).toMatchObject({ containerId: CONTAINER, childIds: ['child-1', 'child-2'] });
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('[AGE-07.1] reel: media_type REELS com video_url; espera o processamento', async () => {
    const calls = graph(
      created(CONTAINER),
      status('inProgress'),
      status('inProgress'),
      status('finished'),
      ok('publish-media'),
      ok('publish-permalink'),
    );
    const { ctx } = context('REEL', [video('v1')]);

    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: MEDIA_ID });
    expect(calls[0]!.form.get('media_type')).toBe('REELS');
    expect(calls[0]!.form.get('video_url')).toContain('/v1');
    // Espera que dobra: 1 s, 2 s.
    expect(sleep.mock.calls).toEqual([[1_000], [2_000]]);
  });

  it('[AGE-06.1] reaproveita o container preparado em FINISHED, sem criar outro', async () => {
    const prepared: InstagramState = { containerId: CONTAINER, createdAt: NOW - 60_000 };
    const calls = graph(status('finished'), ok('publish-media'), ok('publish-permalink'));
    const { ctx } = context('PHOTO', [image('a1')], prepared);

    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: MEDIA_ID });
    expect(calls.map((c) => `${c.method} ${path(c)}`)).toEqual([
      `GET ${CONTAINER}`,
      `POST ${IG_USER}/media_publish`,
      `GET ${MEDIA_ID}`,
    ]);
  });

  it('[AGE-10.2] container guardado já PUBLISHED (media_publish anterior caiu em TIMEOUT) → devolve a mídia, sem criar outro', async () => {
    const earlier: InstagramState = { containerId: CONTAINER, createdAt: Date.parse('2026-12-11T11:59:00Z') };
    const calls = graph(status('published'), ok('publish-media-list'));
    const { ctx } = context('PHOTO', [image('a1')], earlier);

    await expect(publisher.publish(ctx)).resolves.toEqual({
      externalId: MEDIA_ID,
      permalink: 'https://www.instagram.com/p/C0exemplo1/',
    });
    expect(calls.map((c) => `${c.method} ${path(c)}`)).toEqual([`GET ${CONTAINER}`, `GET ${IG_USER}/media`]);
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
  });

  it('[AGE-10.3] container guardado PUBLISHED sem a mídia na lista → incerto, sem criar outro', async () => {
    const earlier: InstagramState = { containerId: CONTAINER, createdAt: NOW - 60_000 };
    const calls = graph(status('published'), { body: { data: [] } });
    const { ctx } = context('PHOTO', [image('a1')], earlier);

    await expect(publisher.publish(ctx)).rejects.toMatchObject({ name: 'PublishUncertainError' });
    expect(ctx.markSendStarted).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('[AGE-10.2] media_publish espera até 60 s (a Meta costuma passar de 10 s)', async () => {
    const timeouts: number[] = [];
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms);
      return new AbortController().signal;
    });
    graph(ok('publish-container'), status('finished'), ok('publish-media'), ok('publish-permalink'));
    const { ctx } = context('PHOTO', [image('a1')]);

    await publisher.publish(ctx);
    expect(timeouts).toEqual([10_000, 10_000, 60_000, 10_000]);
    spy.mockRestore();
  });

  it('[AGE-06.2] container preparado vencido ou perto de vencer → cria outro', async () => {
    const old: InstagramState = { containerId: 'velho', createdAt: NOW - 23.5 * 3_600_000 };
    const calls = graph(
      ok('publish-container'),
      status('finished'),
      ok('publish-media'),
      ok('publish-permalink'),
    );
    const { ctx } = context('PHOTO', [image('a1')], old);

    await publisher.publish(ctx);
    expect(path(calls[0]!)).toBe(`${IG_USER}/media`);
  });

  it('[AGE-08.3] container em ERROR → MEDIA_REJECTED (MEDIA_PROCESSING_FAILED), antes do ponto sem volta', async () => {
    graph(ok('publish-container'), status('error'));
    const { ctx } = context('PHOTO', [image('a1')]);

    const error = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderRejectedError);
    expect(error).toMatchObject({ kind: 'MEDIA', messageKey: 'MEDIA_PROCESSING_FAILED' });
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
  });

  it('[AGE-08.1] processamento que não termina → temporário, sem enviar', async () => {
    graph(ok('publish-container'), ...Array.from({ length: 10 }, () => status('inProgress')));
    const { ctx } = context('REEL', [video('v1')]);
    const now = vi.fn(() => NOW);
    const slow = new InstagramPublisher(
      { appId: '111', appSecret: SECRET, configId: '' },
      {
        pollMs: 1_000,
        waitTimeoutMs: 5_000,
        now,
        sleep: async (ms) => {
          now.mockReturnValue(now() + ms);
        },
      },
    );

    await expect(slow.publish(ctx)).rejects.toMatchObject({
      name: 'ProviderTemporaryError',
      kind: 'TIMEOUT',
    });
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
    // O container fica gravado: a próxima tentativa o reaproveita.
    expect(ctx.saveState).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['downloadFailed', 'MEDIA', 'MEDIA_DOWNLOAD_FAILED'],
    ['aspectRatio', 'MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'],
    ['captionTooLong', 'CONTENT', 'CAPTION_REJECTED'],
    ['spam', 'CONTENT', 'SPAM_SUSPECTED'],
  ])('[AGE-08.3] recusa %s → %s/%s', async (name, kind, messageKey) => {
    graph(fail(name));
    const { ctx } = context('PHOTO', [image('a1')]);
    await expect(publisher.publish(ctx)).rejects.toMatchObject({
      name: 'ProviderRejectedError',
      kind,
      messageKey,
    });
  });

  it('[AGE-08.1][AGE-NF5] cota de 24 h esgotada no media_publish → temporário (RATE_LIMITED)', async () => {
    graph(ok('publish-container'), status('finished'), fail('publishLimit'));
    const { ctx } = context('PHOTO', [image('a1')]);

    const error = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderTemporaryError);
    expect(error).toMatchObject({ kind: 'RATE_LIMITED' });
  });

  it('[AGE-08.1] erro interno do Instagram → temporário', async () => {
    graph(fail('serverError'));
    const { ctx } = context('PHOTO', [image('a1')]);
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });

  it.each([
    ['passwordChanged', 'PASSWORD_CHANGED'],
    ['permission', 'PERMISSION_REMOVED'],
    ['accountUnavailable', 'ACCOUNT_UNAVAILABLE'],
    ['restricted', 'ACCOUNT_UNAVAILABLE'],
  ])('[AGE-08.4] erro de acesso %s → ProviderAuthError(%s)', async (name, reason) => {
    graph(fail(name));
    const { ctx } = context('PHOTO', [image('a1')]);
    const error = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderAuthError);
    expect(error).toMatchObject({ reason });
  });

  it('[AGE-07.5] link indisponível depois de publicar → publicado sem link', async () => {
    graph(ok('publish-container'), status('finished'), ok('publish-media'), { status: 500, body: {} });
    const { ctx } = context('PHOTO', [image('a1')]);
    await expect(publisher.publish(ctx)).resolves.toEqual({ externalId: MEDIA_ID, permalink: null });
  });
});

describe('InstagramPublisher: colaboradores (spec 16)', () => {
  const withCollab = (format: PostFormat, media: PublishMedia[], state: PublishState | null = null) => {
    const built = context(format, media, state);
    built.ctx.target = { ...built.ctx.target, options: { collaborators: ['dra.ana', 'clinica_x'] } };
    return built;
  };
  const metaError = (error: Record<string, unknown>): Reply => ({
    status: 400,
    body: { error: { type: 'OAuthException', fbtrace_id: 'x', ...error } },
  });

  it('[COL-02.1] foto: collaborators como lista JSON no container', async () => {
    const calls = graph(created(CONTAINER), status('finished'), ok('publish-media'), ok('publish-permalink'));
    const { ctx } = withCollab('PHOTO', [image('a1')]);

    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: MEDIA_ID });
    expect(calls[0]!.form.get('collaborators')).toBe('["dra.ana","clinica_x"]');
    expect(calls[0]!.form.get('image_url')).toContain('/a1');
    // O media_publish só leva o container.
    expect(calls[2]!.form.has('collaborators')).toBe(false);
  });

  it('[COL-02.1] reel: collaborators no container do reel', async () => {
    const calls = graph(created(CONTAINER), status('finished'), ok('publish-media'), ok('publish-permalink'));
    const { ctx } = withCollab('REEL', [video('v1')]);

    await publisher.publish(ctx);
    expect(calls[0]!.form.get('media_type')).toBe('REELS');
    expect(calls[0]!.form.get('collaborators')).toBe('["dra.ana","clinica_x"]');
  });

  it('[COL-02.1] carrossel: collaborators só no container pai, nunca nos filhos', async () => {
    const calls = graph(
      created('child-1'),
      created('child-2'),
      status('finished'),
      status('finished'),
      created(CONTAINER),
      status('finished'),
      ok('publish-media'),
      ok('publish-permalink'),
    );
    const { ctx } = withCollab('CAROUSEL', [image('a1'), image('a2')]);

    await publisher.publish(ctx);
    expect(calls[0]!.form.has('collaborators')).toBe(false);
    expect(calls[1]!.form.has('collaborators')).toBe(false);
    expect(calls[4]!.form.get('media_type')).toBe('CAROUSEL');
    expect(calls[4]!.form.get('collaborators')).toBe('["dra.ana","clinica_x"]');
  });

  it('[COL-02.1] sem colaboradores (ou options antigas vazias) o parâmetro não vai', async () => {
    const calls = graph(created(CONTAINER), status('finished'), ok('publish-media'), ok('publish-permalink'));
    const { ctx } = context('PHOTO', [image('a1')]);
    ctx.target = { ...ctx.target, options: { collaborators: [] } };

    await publisher.publish(ctx);
    expect(calls[0]!.form.has('collaborators')).toBe(false);
  });

  it('[COL-02.3] container guardado em FINISHED é reaproveitado com colaboradores, sem criar outro', async () => {
    const prepared: InstagramState = { containerId: CONTAINER, createdAt: NOW - 60_000 };
    const calls = graph(status('finished'), ok('publish-media'), ok('publish-permalink'));
    const { ctx } = withCollab('PHOTO', [image('a1')], prepared);

    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: MEDIA_ID });
    expect(calls.filter((c) => path(c) === `${IG_USER}/media`)).toHaveLength(0);
  });

  it.each([
    ['210/2207066 (User not visible)', { code: 210, error_subcode: 2207066, message: 'User not visible' }],
    ['110/2207018 (Invalid user id)', { code: 110, error_subcode: 2207018 }],
    [
      '#100 citando collaborators',
      { code: 100, message: 'Invalid parameter', error_user_title: 'Invalid collaborators' },
    ],
    [
      '#100 com a mensagem sobre o parâmetro',
      { code: 100, message: '(#100) Param collaborators is invalid' },
    ],
  ])(
    '[COL-02.2] colaborador recusado (%s) → CONTENT_REJECTED com a mensagem pt-BR, sem nova tentativa',
    async (_label, error) => {
      graph(metaError(error));
      const { ctx } = withCollab('PHOTO', [image('a1')]);

      const thrown = await publisher.publish(ctx).catch((e: unknown) => e);
      expect(thrown).toBeInstanceOf(ProviderRejectedError);
      expect(thrown).toMatchObject({ kind: 'CONTENT', messageKey: 'COLLABORATOR_REJECTED' });
      expect(POST_FAILURE_MESSAGES.COLLABORATOR_REJECTED).toBe(COLLAB_MESSAGES.REJECTED);
      expect(ctx.markSendStarted).not.toHaveBeenCalled();
    },
  );

  it('[COL-02.2] no carrossel, a recusa vem do container pai', async () => {
    graph(
      created('child-1'),
      status('finished'),
      metaError({ code: 210, error_subcode: 2207066, message: 'User not visible' }),
    );
    const { ctx } = withCollab('CAROUSEL', [image('a1')]);
    await expect(publisher.publish(ctx)).rejects.toMatchObject({ messageKey: 'COLLABORATOR_REJECTED' });
  });

  it('[COL-02.2] recusa do colaborador só no media_publish → CONTENT_REJECTED, sem nova tentativa', async () => {
    const calls = graph(
      created(CONTAINER),
      status('finished'),
      metaError({ code: 210, error_subcode: 2207066, message: 'User not visible' }),
    );
    const { ctx } = withCollab('PHOTO', [image('a1')]);

    const thrown = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(path(calls[2]!)).toBe(`${IG_USER}/media_publish`);
    expect(thrown).toBeInstanceOf(ProviderRejectedError);
    expect(thrown).toMatchObject({ kind: 'CONTENT', messageKey: 'COLLABORATOR_REJECTED' });
  });

  it('[COL-02.2] no media_publish sem colaboradores, o mesmo erro segue a regra geral', async () => {
    graph(
      created(CONTAINER),
      status('finished'),
      metaError({ code: 100, message: 'Param collaborators is invalid' }),
    );
    const { ctx } = context('PHOTO', [image('a1')]);
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });

  it('[COL-02.2] o mesmo erro num destino sem colaboradores segue a regra geral (temporário)', async () => {
    graph(metaError({ code: 100, message: 'Param collaborators is invalid' }));
    const { ctx } = context('PHOTO', [image('a1')]);
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });

  it('[COL-02.2] outro erro de parâmetro com colaboradores não vira recusa de colaborador', async () => {
    graph(metaError({ code: 100, message: 'Invalid image_url' }));
    const { ctx } = withCollab('PHOTO', [image('a1')]);
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });
});

describe('InstagramPublisher.prepare', () => {
  it('[AGE-06.1][AGE-NF5] confere a cota e cria o container até FINISHED, sem passar do ponto sem volta', async () => {
    const calls = graph(
      { body: fixture('publish-limit').available },
      ok('publish-container'),
      status('finished'),
    );
    const { ctx } = context('PHOTO', [image('a1')]);

    const state = await publisher.prepare(ctx);
    expect(state).toEqual({ containerId: CONTAINER, createdAt: NOW });
    expect(calls.map((c) => `${c.method} ${path(c)}`)).toEqual([
      `GET ${IG_USER}/content_publishing_limit`,
      `POST ${IG_USER}/media`,
      `GET ${CONTAINER}`,
    ]);
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
  });

  it('[AGE-NF5][AGE-06.2] cota esgotada (content_publishing_limit) → temporário, sem criar container', async () => {
    const calls = graph({ body: fixture('publish-limit').exhausted });
    const { ctx } = context('PHOTO', [image('a1')]);

    await expect(publisher.prepare(ctx)).rejects.toMatchObject({
      name: 'ProviderTemporaryError',
      kind: 'RATE_LIMITED',
    });
    expect(calls).toHaveLength(1);
    expect(path(calls[0]!)).toBe(`${IG_USER}/content_publishing_limit`);
  });
});

describe('InstagramPublisher.verify', () => {
  const verify = (state: PublishState | null) => {
    const { ctx } = context('PHOTO', [image('a1')], state);
    return publisher.verify({
      credentials: ctx.credentials,
      target: ctx.target,
      state,
      sendStartedAt: new Date('2026-12-11T12:00:00Z'),
    });
  };

  it('[AGE-10.2] container PUBLISHED → acha a mídia pela legenda e pelo horário', async () => {
    const calls = graph(status('published'), ok('publish-media-list'));
    await expect(verify({ containerId: CONTAINER, createdAt: NOW })).resolves.toEqual({
      status: 'PUBLISHED',
      result: { externalId: MEDIA_ID, permalink: 'https://www.instagram.com/p/C0exemplo1/' },
    });
    expect(calls[1]!.url.searchParams.get('limit')).toBe('25');
  });

  it('[AGE-10.3] container PUBLISHED sem mídia correspondente → UNKNOWN', async () => {
    graph(status('published'), { body: { data: [] } });
    await expect(verify({ containerId: CONTAINER, createdAt: NOW })).resolves.toEqual({ status: 'UNKNOWN' });
  });

  it('[AGE-10.2] container FINISHED → NOT_PUBLISHED (é seguro repetir)', async () => {
    graph(status('finished'));
    await expect(verify({ containerId: CONTAINER, createdAt: NOW })).resolves.toEqual({
      status: 'NOT_PUBLISHED',
    });
  });

  it('[AGE-10.2] sem container → NOT_PUBLISHED, sem chamar a rede', async () => {
    const calls = graph();
    await expect(verify(null)).resolves.toEqual({ status: 'NOT_PUBLISHED' });
    expect(calls).toHaveLength(0);
  });

  it('[AGE-10.2] id da mídia já gravado → PUBLISHED direto', async () => {
    graph(ok('publish-permalink'));
    await expect(
      verify({ containerId: CONTAINER, createdAt: NOW, mediaId: MEDIA_ID }),
    ).resolves.toMatchObject({
      status: 'PUBLISHED',
      result: { externalId: MEDIA_ID },
    });
  });
});

describe('InstagramPublisher.publishComment', () => {
  const comments = fixture('comment-errors');
  const failComment = (name: string, httpStatus = 400): Reply => ({
    status: httpStatus,
    body: comments[name],
  });
  const commentCtx = () => {
    const order: string[] = [];
    const ctx: CommentContext = {
      credentials: { accountId: 'acc-1', externalId: IG_USER, accessToken: TOKEN },
      comment: { targetId: 't-1', postExternalId: MEDIA_ID, text: '#saude #bemestar' },
      markSendStarted: vi.fn(async () => {
        order.push('send');
      }),
    };
    return { ctx, order };
  };

  it('[CMP-11.3] comenta no post publicado, marcando o envio antes do POST', async () => {
    const calls = graph(ok('comment-create'));
    const { ctx, order } = commentCtx();
    const result = await publisher.publishComment(ctx);

    expect(result).toEqual({ externalId: '17858893269000001', permalink: null });
    expect(order).toEqual(['send']);
    expect(calls[0]!.method).toBe('POST');
    expect(path(calls[0]!)).toBe(`${MEDIA_ID}/comments`);
    expect(calls[0]!.form.get('message')).toBe('#saude #bemestar');
    expect(calls[0]!.form.get('access_token')).toBe(TOKEN);
  });

  it.each([
    ['invalidText', 'CONTENT', 'CONTENT_REJECTED'],
    ['spam', 'CONTENT', 'CONTENT_REJECTED'],
    ['permission', 'PERMISSION', 'PERMISSION_MISSING'],
    ['permissionScope', 'PERMISSION', 'PERMISSION_MISSING'],
    ['postUnavailable', 'POST_UNAVAILABLE', 'POST_UNAVAILABLE'],
  ] as const)(
    '[CMP-11.4] erro %s recusa só o comentário (%s), sem mandar a conta reconectar',
    async (name, reason, key) => {
      graph(failComment(name));
      const error = await publisher.publishComment(commentCtx().ctx).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CommentRejectedError);
      expect(error).toMatchObject({ reason, messageKey: key });
    },
  );

  it('[CMP-11.4] token vencido vira erro de acesso (a conta vai para reconexão)', async () => {
    graph(failComment('tokenExpired', 401));
    await expect(publisher.publishComment(commentCtx().ctx)).rejects.toBeInstanceOf(ProviderAuthError);
  });

  it('[CMP-11.4] falha da rede é temporária (o ciclo confere antes de tentar de novo)', async () => {
    graph(failComment('serverError', 500));
    await expect(publisher.publishComment(commentCtx().ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });
});

describe('InstagramPublisher.verifyComment', () => {
  const verifyCtx = (sendStartedAt: string, text: string = '#saude #bemestar'): CommentVerifyContext => ({
    credentials: { accountId: 'acc-1', externalId: IG_USER, accessToken: TOKEN },
    comment: { targetId: 't-1', postExternalId: MEDIA_ID, text },
    sendStartedAt: new Date(sendStartedAt),
  });

  it('[CMP-11.6] acha o comentário da própria conta, com o texto exato, feito depois do envio', async () => {
    const calls = graph(ok('comment-list'));
    const result = await publisher.verifyComment(verifyCtx('2026-12-14T12:00:00Z'));

    expect(result).toEqual({
      status: 'PUBLISHED',
      result: { externalId: '17858893269000001', permalink: null },
    });
    expect(calls[0]!.method).toBe('GET');
    expect(path(calls[0]!)).toBe(`${MEDIA_ID}/comments`);
    expect(calls[0]!.url.searchParams.get('limit')).toBe('50');
  });

  it('[CMP-11.6] ignora o mesmo texto de outro autor e o comentário anterior ao envio', async () => {
    graph(ok('comment-list'));
    // O da própria conta saiu às 12:00:05; com o envio às 12:05, só sobram o de outro autor e o antigo.
    await expect(publisher.verifyComment(verifyCtx('2026-12-14T12:05:00Z'))).resolves.toEqual({
      status: 'NOT_PUBLISHED',
    });
  });

  it('[CMP-11.6] texto diferente não conta como publicado', async () => {
    graph(ok('comment-list'));
    await expect(publisher.verifyComment(verifyCtx('2026-12-14T12:00:00Z', 'outro texto'))).resolves.toEqual({
      status: 'NOT_PUBLISHED',
    });
  });
});
