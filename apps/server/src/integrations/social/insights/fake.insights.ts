import type { PostFormat, SocialReauthReason } from '@crmsociais/shared';
import { ProviderAuthError, ProviderTemporaryError, type ProviderTemporaryKind } from '../social-provider';
import {
  type AccountHistoryDay,
  type AccountMetrics,
  addDays,
  type CollabInviteRead,
  EMPTY_METRICS,
  InsightsPermissionError,
  InsightsTargetGoneError,
  type InsightsPlatform,
  type ListNativePostsOptions,
  metaDate,
  type MetricValues,
  type NativePost,
  type NativePostPage,
  type PostMetricsResult,
  type PostMetricsTarget,
  type PublishCredentials,
  type SocialInsights,
} from './social-insights';

/** O que a próxima chamada faz. Sem roteiro, responde com os valores configurados. */
export type FakeInsightsOutcome =
  | { type: 'ok' }
  /** `postMetrics`: valores e o id definitivo do post (TikTok: `publish_id` resolvido). */
  | { type: 'resolved'; externalId: string; permalink: string | null }
  /** `accountMetrics`: seguidores sem a série diária, com `permissionMissing` (YouTube sem Analytics). */
  | { type: 'dailyPermission' }
  | { type: 'permission' }
  | { type: 'gone' }
  | { type: 'auth'; reason: SocialReauthReason }
  | { type: 'temporary'; kind?: ProviderTemporaryKind };

export interface FakePostCall {
  accountId: string;
  externalPostId: string;
  format: PostFormat;
  privateVideo: boolean | undefined;
}

export interface FakeAccountCall {
  accountId: string;
  since: Date;
  until: Date;
}

export interface FakeCollabCall {
  accountId: string;
  mediaId: string;
}

export interface FakeListCall extends ListNativePostsOptions {
  accountId: string;
}

const FAKE_DAILY_WINDOW_DAYS: Record<InsightsPlatform, number> = {
  INSTAGRAM: 2,
  FACEBOOK: 2,
  TIKTOK: 0,
  YOUTUBE: 5,
};

const DEFAULT_POST: MetricValues = { views: 100, reach: 80, likes: 10, comments: 2, shares: 1, saves: 3 };

/**
 * Métricas falsas, só com `NODE_ENV=test` (MET-NF4): valores e erros configuráveis por teste, e o
 * registro das chamadas (os testes provam que só ids e credenciais lidas na hora chegam aqui).
 */
export class FakeInsights implements SocialInsights {
  /** Valores por id do post na rede; sem entrada, `defaultPost`. */
  readonly postValues = new Map<string, MetricValues>();
  defaultPost: MetricValues = DEFAULT_POST;
  /** Seguidores por id da conta (`credentials.accountId`); sem entrada, `defaultFollowers`. */
  readonly followers = new Map<string, number | null>();
  defaultFollowers: number | null = 1000;
  /** Alcance e visualizações devolvidos para cada dia pedido. */
  dayValues: { reach: number | null; views: number | null } = { reach: 500, views: 900 };
  /** Posts nativos por id da conta (`credentials.accountId`), em qualquer ordem (spec 15). */
  readonly nativePosts = new Map<string, NativePost[]>();
  /** Histórico diário por id da conta; sem entrada, um dia por data pedida com `dayValues`. */
  readonly historyDays = new Map<string, AccountHistoryDay[]>();
  readonly postCalls: FakePostCall[] = [];
  readonly accountCalls: FakeAccountCall[] = [];
  readonly listCalls: FakeListCall[] = [];
  readonly historyCalls: FakeAccountCall[] = [];
  /** Convites por id da mídia (spec 16); sem entrada, lista vazia (a coleta grava `UNKNOWN`). */
  readonly collabValues = new Map<string, CollabInviteRead[]>();
  readonly collabCalls: FakeCollabCall[] = [];
  private collabScript: FakeInsightsOutcome[] = [];
  private postScript: FakeInsightsOutcome[] = [];
  private accountScript: FakeInsightsOutcome[] = [];
  private listScript: FakeInsightsOutcome[] = [];
  private historyScript: FakeInsightsOutcome[] = [];

  /** A mesma janela do adapter real da rede (Meta 2, YouTube 5, TikTok 0). */
  readonly dailyWindowDays: number;

  constructor(readonly platform: InsightsPlatform) {
    this.dailyWindowDays = FAKE_DAILY_WINDOW_DAYS[platform];
  }

  /** Próximos resultados de `postMetrics`, em ordem. */
  willPost(...outcomes: FakeInsightsOutcome[]): this {
    this.postScript.push(...outcomes);
    return this;
  }

  /** Próximos resultados de `accountMetrics`, em ordem. */
  willAccount(...outcomes: FakeInsightsOutcome[]): this {
    this.accountScript.push(...outcomes);
    return this;
  }

  /** Próximos resultados de `listNativePosts`, em ordem (uma entrada por chamada). */
  willList(...outcomes: FakeInsightsOutcome[]): this {
    this.listScript.push(...outcomes);
    return this;
  }

  /** Próximos resultados de `accountHistory`, em ordem. */
  willHistory(...outcomes: FakeInsightsOutcome[]): this {
    this.historyScript.push(...outcomes);
    return this;
  }

  /** Próximos resultados de `collabInvites`, em ordem. */
  willCollab(...outcomes: FakeInsightsOutcome[]): this {
    this.collabScript.push(...outcomes);
    return this;
  }

  reset(): void {
    this.collabValues.clear();
    this.collabCalls.length = 0;
    this.collabScript = [];
    this.nativePosts.clear();
    this.historyDays.clear();
    this.listCalls.length = 0;
    this.historyCalls.length = 0;
    this.listScript = [];
    this.historyScript = [];
    this.postValues.clear();
    this.followers.clear();
    this.defaultPost = DEFAULT_POST;
    this.defaultFollowers = 1000;
    this.dayValues = { reach: 500, views: 900 };
    this.postCalls.length = 0;
    this.accountCalls.length = 0;
    this.postScript = [];
    this.accountScript = [];
  }

  postMetrics(
    credentials: PublishCredentials,
    externalPostId: string,
    format: PostFormat,
    target?: PostMetricsTarget,
  ): Promise<PostMetricsResult> {
    this.postCalls.push({
      accountId: credentials.accountId,
      externalPostId,
      format,
      privateVideo: target?.privateVideo,
    });
    const outcome = this.postScript.shift() ?? { type: 'ok' };
    if (outcome.type !== 'ok' && outcome.type !== 'resolved') return Promise.reject(failure(outcome));
    const values = this.postValues.get(externalPostId) ?? this.defaultPost;
    // Saves não existem no Facebook (seção 2).
    return Promise.resolve({
      ...EMPTY_METRICS,
      ...values,
      ...(this.platform === 'FACEBOOK' ? { saves: null } : {}),
      ...(outcome.type === 'resolved'
        ? { resolved: { externalId: outcome.externalId, permalink: outcome.permalink } }
        : {}),
    });
  }

  accountMetrics(credentials: PublishCredentials, since: Date, until: Date): Promise<AccountMetrics> {
    this.accountCalls.push({ accountId: credentials.accountId, since, until });
    const outcome = this.accountScript.shift() ?? { type: 'ok' };
    if (outcome.type !== 'ok' && outcome.type !== 'dailyPermission') return Promise.reject(failure(outcome));
    const days = [];
    for (let date = metaDate(since); date < metaDate(until); date = addDays(date, 1)) {
      days.push({ date, ...this.dayValues });
    }
    const followers = this.followers.has(credentials.accountId)
      ? (this.followers.get(credentials.accountId) ?? null)
      : this.defaultFollowers;
    if (outcome.type === 'dailyPermission')
      return Promise.resolve({ followers, days: [], permissionMissing: true });
    return Promise.resolve({ followers, days });
  }

  /** Convites configurados da mídia (só Instagram, como o adapter real). */
  collabInvites(credentials: PublishCredentials, mediaId: string): Promise<CollabInviteRead[]> {
    this.collabCalls.push({ accountId: credentials.accountId, mediaId });
    const outcome = this.collabScript.shift() ?? { type: 'ok' };
    if (outcome.type !== 'ok') return Promise.reject(failure(outcome));
    return Promise.resolve(this.collabValues.get(mediaId) ?? []);
  }

  /**
   * Posts configurados da conta a partir de `since`, do mais novo ao mais velho, em páginas de
   * `limit`. O cursor é a posição do próximo item.
   */
  listNativePosts(credentials: PublishCredentials, options: ListNativePostsOptions): Promise<NativePostPage> {
    this.listCalls.push({ accountId: credentials.accountId, ...options });
    const outcome = this.listScript.shift() ?? { type: 'ok' };
    if (outcome.type !== 'ok') return Promise.reject(failure(outcome));
    const all = (this.nativePosts.get(credentials.accountId) ?? [])
      .filter((post) => post.publishedAt >= options.since)
      .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
    const start = options.cursor ? Number(options.cursor) : 0;
    const end = start + Math.max(1, options.limit);
    return Promise.resolve({
      posts: all.slice(start, end),
      nextCursor: end < all.length ? String(end) : null,
    });
  }

  /** Dias configurados da conta em `[since, until)`; sem configuração, `dayValues` (TikTok: nenhum). */
  accountHistory(
    credentials: PublishCredentials,
    range: { since: Date; until: Date },
  ): Promise<AccountHistoryDay[]> {
    this.historyCalls.push({ accountId: credentials.accountId, ...range });
    const outcome = this.historyScript.shift() ?? { type: 'ok' };
    if (outcome.type !== 'ok') return Promise.reject(failure(outcome));
    const first = metaDate(range.since);
    const last = metaDate(range.until);
    const configured = this.historyDays.get(credentials.accountId);
    if (configured) {
      return Promise.resolve(configured.filter((day) => day.date >= first && day.date < last));
    }
    if (this.platform === 'TIKTOK') return Promise.resolve([]);
    const days: AccountHistoryDay[] = [];
    for (let date = first; date < last; date = addDays(date, 1)) {
      days.push({ date, ...this.dayValues, followers: null });
    }
    return Promise.resolve(days);
  }
}

/** Erro do roteiro; `ok`, `resolved` e `dailyPermission` não são erro (roteiro trocado de método). */
function failure(outcome: FakeInsightsOutcome): Error {
  if (outcome.type === 'ok' || outcome.type === 'resolved' || outcome.type === 'dailyPermission') {
    return new Error(`Roteiro ${outcome.type} usado no método errado`);
  }
  if (outcome.type === 'permission') return new InsightsPermissionError();
  if (outcome.type === 'gone') return new InsightsTargetGoneError();
  if (outcome.type === 'auth') return new ProviderAuthError(outcome.reason);
  return new ProviderTemporaryError(outcome.kind ?? 'SERVER_ERROR');
}
