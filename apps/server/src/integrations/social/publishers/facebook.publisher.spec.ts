/** Contrato do publisher do Facebook contra respostas em `test/fixtures/social/facebook/publish-*`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PostFormat } from '@crmsociais/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appSecretProof } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import { FacebookPublisher } from './facebook.publisher';
import {
  type PublishContext,
  type PublishMedia,
  type PublishState,
  ProviderRejectedError,
} from './social-publisher';

const SECRET = 'segredo-do-app';
const TOKEN = 'token-da-pagina';
const PAGE = '104000000000001';
const POST_ID = '104000000000001_200000000000001';
const PHOTO_POST_ID = '104000000000001_200000000000002';
const VIDEO_ID = '400000000000001';

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/facebook');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const errors = fixture('publish-errors');
const permalinks = fixture('publish-permalink');
const posts = fixture('publish-published-posts');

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
const fail = (name: string, status = 400): Reply => ({ status, body: errors[name] });
const permalink = (name: 'post' | 'video'): Reply => ({ body: permalinks[name] });

const publisher = new FacebookPublisher({ appId: '111', appSecret: SECRET, configId: '' });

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

const context = (
  format: PostFormat,
  media: PublishMedia[] = [],
  options: Record<string, unknown> = {},
  state: PublishState | null = null,
) => {
  const order: string[] = [];
  const saved: PublishState[] = [];
  const ctx: PublishContext = {
    credentials: { accountId: 'acc-1', externalId: PAGE, accessToken: TOKEN },
    target: {
      id: 't-1',
      postId: 'p-1',
      platform: 'FACEBOOK',
      format,
      caption: 'Legenda do post',
      options,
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
  return { ctx, order, saved };
};

const route = (call: Call) =>
  `${call.method} ${call.url.host}${call.url.pathname.replace(/\/v\d+\.\d+/, '')}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FacebookPublisher.publish', () => {
  it('[AGE-07.2][AGE-07.5] texto em /feed: id e link', async () => {
    const calls = graph(ok('publish-feed'), permalink('post'));
    const { ctx, order } = context('TEXT');

    await expect(publisher.publish(ctx)).resolves.toEqual({
      externalId: POST_ID,
      permalink: 'https://www.facebook.com/104000000000001/posts/200000000000001',
    });
    expect(calls.map(route)).toEqual([
      `POST graph.facebook.com/${PAGE}/feed`,
      `GET graph.facebook.com/${POST_ID}`,
    ]);
    expect(calls[0]!.form.get('message')).toBe('Legenda do post');
    expect(calls[0]!.form.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
    expect(calls[0]!.url.search).toBe('');
    expect(order).toEqual(['send', 'save']);
  });

  it('[AGE-07.2] texto com link: `link` em /feed', async () => {
    const calls = graph(ok('publish-feed'), permalink('post'));
    const { ctx } = context('LINK', [], { link: 'https://clinica.exemplo.test/artigo' });

    await publisher.publish(ctx);
    expect(calls[0]!.form.get('link')).toBe('https://clinica.exemplo.test/artigo');
  });

  it('[AGE-07.2][AGE-07.6] uma foto em /photos com link assinado e `caption`; id do post', async () => {
    const calls = graph(ok('publish-photo'), permalink('post'));
    const { ctx } = context('PHOTO', [image('a1')]);

    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: PHOTO_POST_ID });
    expect(route(calls[0]!)).toBe(`POST graph.facebook.com/${PAGE}/photos`);
    expect(calls[0]!.form.get('url')).toBe('https://storage.exemplo.test/a1?assinado');
    expect(calls[0]!.form.get('caption')).toBe('Legenda do post');
    expect(calls[0]!.form.has('published')).toBe(false);
  });

  it('[AGE-07.2] várias fotos: não publicadas, depois /feed com attached_media', async () => {
    const calls = graph(
      { body: { id: 'foto-1' } },
      { body: { id: 'foto-2' } },
      ok('publish-feed'),
      permalink('post'),
    );
    const { ctx, order, saved } = context('PHOTO', [image('a1'), image('a2')]);

    await expect(publisher.publish(ctx)).resolves.toMatchObject({ externalId: POST_ID });
    expect(calls[0]!.form.get('published')).toBe('false');
    expect(calls[1]!.form.get('url')).toContain('/a2');
    const feed = calls[2]!.form;
    expect(route(calls[2]!)).toBe(`POST graph.facebook.com/${PAGE}/feed`);
    expect(feed.get('attached_media[0]')).toBe('{"media_fbid":"foto-1"}');
    expect(feed.get('attached_media[1]')).toBe('{"media_fbid":"foto-2"}');
    expect(feed.get('message')).toBe('Legenda do post');
    // As fotos sobem antes do ponto sem volta e ficam gravadas para a próxima tentativa.
    expect(order).toEqual(['save', 'send', 'save']);
    expect(saved[0]).toEqual({ photoIds: ['foto-1', 'foto-2'] });
  });

  it('[AGE-07.2] várias fotos: nova tentativa reaproveita as fotos já enviadas', async () => {
    const calls = graph(ok('publish-feed'), permalink('post'));
    const { ctx } = context('PHOTO', [image('a1'), image('a2')], {}, { photoIds: ['foto-1', 'foto-2'] });

    await publisher.publish(ctx);
    expect(calls.map(route)[0]).toBe(`POST graph.facebook.com/${PAGE}/feed`);
  });

  it('[AGE-07.2] vídeo em /videos pelo host de vídeo, com file_url e descrição; link relativo vira absoluto', async () => {
    const calls = graph(ok('publish-video'), permalink('video'));
    const { ctx } = context('VIDEO', [video('v1')]);

    await expect(publisher.publish(ctx)).resolves.toEqual({
      externalId: VIDEO_ID,
      permalink: 'https://www.facebook.com/paginadeteste/videos/400000000000001/',
    });
    expect(route(calls[0]!)).toBe(`POST graph-video.facebook.com/${PAGE}/videos`);
    expect(calls[0]!.form.get('file_url')).toBe('https://storage.exemplo.test/v1?assinado');
    expect(calls[0]!.form.get('description')).toBe('Legenda do post');
  });

  it.each([
    ['invalidImage', 'MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'],
    ['cannotFetchVideo', 'MEDIA', 'MEDIA_DOWNLOAD_FAILED'],
    ['abusive', 'CONTENT', 'SPAM_SUSPECTED'],
    ['duplicate', 'CONTENT', 'DUPLICATE_CONTENT'],
  ])('[AGE-08.3] recusa %s → %s/%s', async (name, kind, messageKey) => {
    graph(fail(name));
    const { ctx } = context('PHOTO', [image('a1')]);
    const error = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderRejectedError);
    expect(error).toMatchObject({ kind, messageKey });
  });

  it.each([
    ['passwordChanged', 'PASSWORD_CHANGED'],
    ['permission', 'PERMISSION_REMOVED'],
  ])('[AGE-08.4] erro de acesso %s → ProviderAuthError(%s)', async (name, reason) => {
    graph(fail(name));
    const { ctx } = context('TEXT');
    const error = await publisher.publish(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderAuthError);
    expect(error).toMatchObject({ reason });
  });

  it('[AGE-08.1][AGE-10.2] 5xx depois do ponto sem volta → temporário (a verificação decide)', async () => {
    graph({ status: 503, body: {} });
    const { ctx } = context('TEXT');
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
    expect(ctx.markSendStarted).toHaveBeenCalled();
  });

  it('[AGE-08.1] erro transitório nas fotos não publicadas → temporário, antes do ponto sem volta', async () => {
    graph(fail('unknown'));
    const { ctx } = context('PHOTO', [image('a1'), image('a2')]);
    await expect(publisher.publish(ctx)).rejects.toBeInstanceOf(ProviderTemporaryError);
    expect(ctx.markSendStarted).not.toHaveBeenCalled();
  });

  it('[AGE-07.5] sem `permalink_url` → endereço do post da Página', async () => {
    graph(ok('publish-feed'), { status: 500, body: {} });
    const { ctx } = context('TEXT');
    await expect(publisher.publish(ctx)).resolves.toEqual({
      externalId: POST_ID,
      permalink: `https://www.facebook.com/${POST_ID}`,
    });
  });

  it('[AGE-10.2] erro de acesso ao buscar o link com o post já criado não derruba a publicação', async () => {
    graph(ok('publish-feed'), fail('passwordChanged'));
    const { ctx } = context('TEXT');
    await expect(publisher.publish(ctx)).resolves.toEqual({
      externalId: POST_ID,
      permalink: `https://www.facebook.com/${POST_ID}`,
    });
  });
});

describe('FacebookPublisher.verify', () => {
  const sendStartedAt = new Date('2026-12-11T12:00:00Z');
  const verify = (state: PublishState | null = null) => {
    const { ctx } = context('TEXT', [], {}, state);
    return publisher.verify({ credentials: ctx.credentials, target: ctx.target, state, sendStartedAt });
  };

  it('[AGE-10.2] achou em published_posts pela mensagem exata → PUBLISHED', async () => {
    const calls = graph({ body: posts.found });
    await expect(verify()).resolves.toEqual({
      status: 'PUBLISHED',
      result: {
        externalId: POST_ID,
        permalink: 'https://www.facebook.com/104000000000001/posts/200000000000001',
      },
    });
    expect(route(calls[0]!)).toBe(`GET graph.facebook.com/${PAGE}/published_posts`);
    expect(calls[0]!.url.searchParams.get('since')).toBe(String((sendStartedAt.getTime() - 60_000) / 1000));
  });

  it('[AGE-10.3] não achou → UNKNOWN (não há como provar que não saiu)', async () => {
    graph({ body: posts.notFound });
    await expect(verify()).resolves.toEqual({ status: 'UNKNOWN' });
  });

  it('[AGE-10.2] id do post já gravado → PUBLISHED sem procurar', async () => {
    const calls = graph(permalink('post'));
    await expect(verify({ postId: POST_ID })).resolves.toMatchObject({
      status: 'PUBLISHED',
      result: { externalId: POST_ID },
    });
    expect(calls).toHaveLength(1);
  });
});
