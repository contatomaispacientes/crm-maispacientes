import { randomUUID } from 'node:crypto';
import {
  HISTORY_DAILY_DETECT_LIMIT,
  HISTORY_DAYS,
  HISTORY_IMPORT_ACTIVE_STATUSES,
  HISTORY_IMPORT_FAILURE_MESSAGES,
  HISTORY_IMPORT_FINISHED_STATUSES,
  type HistoryImportFailure,
  METRIC_LADDER_STAGES,
  METRIC_STAGE_OFFSETS,
  normalizeSearch,
  type SocialPlatform,
  startOfDayInTimeZone,
} from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { HistoryImport } from '../../generated/prisma/client';
import { safeFetch, type SafeFetchDeps } from '../../integrations/fetch/safe-fetch';
import { InsightsRegistry } from '../../integrations/social/insights/insights-registry';
import { isTikTokVideoId } from '../../integrations/social/insights/tiktok.insights';
import {
  addDays,
  InsightsNotConfiguredError,
  InsightsPermissionError,
  InsightsTargetGoneError,
  metaDate,
  metaDayStart,
  type MetricValues,
  type NativePost,
  type PublishCredentials,
  type SocialInsights,
} from '../../integrations/social/insights/social-insights';
import { ProviderAuthError } from '../../integrations/social/social-provider';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AccountNotUsableError, GrantTokensService } from '../connections/grant-tokens.service';
import { ConnectionHealthService } from '../connections/health.service';
import { assetStorageKey } from '../media/asset-key';
import { isPrivateVideo, MetricsCollectService } from '../metrics/collect.service';
import type { CollectAccountJob } from '../metrics/metrics-queue';
import { isUniqueViolation } from '../posts/occurrences';
import { errorKind, publishCredentials } from '../posts/publish-target.loader';
import {
  HISTORY_ACCOUNT_DAYS_JOB,
  HISTORY_DETECT_JOB,
  HISTORY_PAGE_JOB,
  type HistoryDetectJob,
  type HistoryJob,
  HistoryQueue,
  historyDetectJobId,
  historyStepJobId,
} from './history-queue';
import {
  dbDate,
  HISTORY_DAYS_WINDOW,
  HISTORY_DAYS_WINDOWS,
  HISTORY_PAGES_DONE,
  historyDaysCursor,
  historyDaysWindow,
  markNativeSeen,
  oldestOwnerId,
} from './history-store';

/** Transporte e resolvedor do download da capa: os testes trocam por um servidor local. */
export const HISTORY_SAFE_FETCH_DEPS = Symbol('HISTORY_SAFE_FETCH_DEPS');

/**
 * Posts por página (um job cada, HIS-05.5): até 1 lista + 5 métricas + 5 capas por job, para o
 * limitador da fila `history` valer ~por chamada. 1.000 posts = 200 jobs (HIS-NF1).
 */
export const HISTORY_PAGE_SIZE = 5;
/** Tentativas por página com falha temporária (seção 2). */
export const HISTORY_MAX_ATTEMPTS = 5;
/**
 * Espera antes da 2ª à 5ª tentativa, em minutos. Fica abaixo dos 15 min da retomada do scheduler
 * (HIS-NF2), para a importação esperando não parecer parada.
 */
export const HISTORY_RETRY_DELAYS_MIN = Object.freeze([1, 2, 4, 8] as const);

/** Capa (HIS-02.4, decisão 5). */
export const COVER_MAX_BYTES = 2 * 1024 * 1024;
export const COVER_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const COVER_TIMEOUT_MS = 10_000;
const COVER_MAX_REDIRECTS = 3;
const COVER_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** `CHECK char_length(posts.caption) <= 65000` (contado em code points). */
const CAPTION_MAX = 65_000;
/** As redes cujas contagens já vêm na lista (seção 2): Instagram e Facebook pedem `postMetrics`. */
const LIST_METRICS_PLATFORMS: readonly SocialPlatform[] = ['TIKTOK', 'YOUTUBE'];
const LADDER_END_MS = METRIC_STAGE_OFFSETS.T7D;
/** Folga entre o relógio da rede e o nosso ao comparar com o envio de um destino pendente. */
const PENDING_CLOCK_SLACK_MS = 5 * 60_000;

export type HistoryOutcome = 'PAGE' | 'DAYS' | 'DONE' | 'PARTIAL' | 'FAILED' | 'RETRY' | 'SKIPPED';
export type DetectOutcome = { imported: number; skipped: number } | 'SKIPPED';

/** Corta a legenda no limite do banco sem partir um caractere. */
export function cutCaption(caption: string): string {
  if (caption.length <= CAPTION_MAX) return caption;
  const chars = Array.from(caption);
  return chars.length <= CAPTION_MAX ? caption : chars.slice(0, CAPTION_MAX).join('');
}

/**
 * Próximo marco da escada depois de `now` para um post importado com menos de 7 dias (HIS-03.2):
 * a varredura da coleta só o pega a partir daí; `null` com 7 dias ou mais (valor final).
 */
export function nextLadderAt(publishedAt: Date, now: Date): Date | null {
  const age = now.getTime() - publishedAt.getTime();
  if (age >= LADDER_END_MS) return null;
  for (const stage of METRIC_LADDER_STAGES) {
    const at = publishedAt.getTime() + METRIC_STAGE_OFFSETS[stage];
    if (at > now.getTime()) return new Date(at);
  }
  return null;
}

/** O que a criação do post nativo precisa saber, além do post da rede. */
interface NativeContext {
  locationId: string;
  accountId: string;
  platform: SocialPlatform;
  adapter: SocialInsights;
  credentials: PublishCredentials;
  authorId: string;
  /** Importação em andamento (ausente na detecção diária). */
  importId?: string;
  importStartedAt?: Date;
}

type PostResult = 'IMPORTED' | 'SKIPPED' | 'OWN' | 'STOPPED';

type ImportRow = HistoryImport & {
  account: { id: string; platform: SocialPlatform; status: string };
  location: { timezone: string };
};

/** O `published_at` mais novo da lista, ou `null` se vazia. */
const latestOf = (posts: readonly NativePost[]): Date | null =>
  posts.length === 0 ? null : new Date(Math.max(...posts.map((p) => p.publishedAt.getTime())));

/** Desfaz a transação da página quando outro job já avançou ou alguém cancelou. */
class PageNotAdvanced extends Error {}

/** Desfaz a criação de um post quando a importação deixou de rodar (cancelada) no meio da página. */
class ImportStopped extends Error {}

/** Erro que encerra a importação com um motivo, sem nova tentativa. */
class HistoryStop extends Error {
  constructor(
    readonly status: 'FAILED' | 'PARTIAL',
    readonly reason: HistoryImportFailure,
  ) {
    super(reason);
    this.name = 'HistoryStop';
  }
}

/**
 * Importação do histórico no worker (spec 15, seção 4.1), sempre no contexto do tenant do job
 * (RLS). Cada job é um passo curto: uma página de posts (`history-page`) ou o histórico diário
 * (`history-account-days`). O cursor, os contadores e a fase ficam em `history_imports`, então
 * cancelar, retomar (HIS-NF2) e repetir funcionam por página, sem duplicar (índice único por conta
 * e `external_id`). Nos logs só ids, contagens e o tipo do erro (HIS-05.6).
 */
@Injectable()
export class HistoryRunner {
  private readonly logger = new Logger('HistoryRunner');

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly tokens: GrantTokensService,
    private readonly health: ConnectionHealthService,
    private readonly insights: InsightsRegistry,
    private readonly collect: MetricsCollectService,
    private readonly storage: StorageAdapter,
    private readonly queue: HistoryQueue,
    @Inject(ENV) private readonly env: Env,
    @Inject(HISTORY_SAFE_FETCH_DEPS) private readonly fetchDeps: SafeFetchDeps,
  ) {}

  /** Jobs `history-page` e `history-account-days`: a fase vem do banco, não do nome do job. */
  async step(job: HistoryJob, now = new Date()): Promise<HistoryOutcome> {
    const found = await this.load(job.importId);
    // Outra sub-conta (RLS), cancelada ou já terminada: nada a fazer (HIS-01.6).
    if (!found || !HISTORY_IMPORT_ACTIVE_STATUSES.includes(found.status)) return this.skip(job, 'not_active');
    let row = found;
    if (row.status === 'QUEUED') {
      const { count } = await this.prisma.db.historyImport.updateMany({
        where: { id: row.id, status: 'QUEUED' },
        data: { status: 'RUNNING', startedAt: now },
      });
      if (count === 0) return this.skip(job, 'not_active');
      row = (await this.load(row.id))!;
    }
    try {
      if (row.account.status !== 'ACTIVE') {
        throw new HistoryStop(
          'FAILED',
          row.account.status === 'NEEDS_REAUTH' ? 'NEEDS_REAUTH' : 'ACCOUNT_UNAVAILABLE',
        );
      }
      // Antes do token: rede sem app configurado não renova token.
      const adapter = this.insights.get(row.account.platform);
      const credentials = publishCredentials(await this.tokens.getCredentials(row.accountId, now));
      const window = historyDaysWindow(row.cursor);
      return window === null
        ? await this.page(job, row, adapter, credentials)
        : await this.days(job, row, window, adapter, credentials, now);
    } catch (error) {
      return this.onError(job, row, error);
    }
  }

  /**
   * Detecção diária de novos posts nativos (HIS-04), chamada pela coleta diária da conta que deu
   * certo: só confere a elegibilidade (HIS-04.2) e enfileira a primeira página na fila `history`
   * (HIS-05.5). Nenhuma chamada à rede aqui. Falhas só vão a log.
   */
  async scheduleDetect(job: CollectAccountJob, now = new Date()): Promise<boolean> {
    try {
      const account = await this.detectable(job.accountId);
      if (!account) return false;
      await this.queue.enqueue(
        HISTORY_DETECT_JOB,
        {
          agencyId: job.agencyId,
          locationId: account.locationId,
          accountId: account.id,
          since: account.since.toISOString(),
          cursor: null,
          imported: 0,
          latest: null,
        },
        historyDetectJobId(account.id, now),
      );
      return true;
    } catch (error) {
      this.logger.warn({
        msg: 'history_detect_not_enqueued',
        locationId: job.locationId,
        accountId: job.accountId,
        error: errorKind(error),
      });
      return false;
    }
  }

  /**
   * Uma página da detecção diária (HIS-04.1): os posts da rede a partir do mais recente conhecido
   * (`since`, fixo na rodada), até `HISTORY_DAILY_DETECT_LIMIT` importados por dia. O mais recente
   * visto (`native_seen_at`) só avança quando a lista acaba: com mais posts novos que o limite, o dia
   * seguinte recomeça do mesmo `since` e a deduplicação pula os já importados (sem perder posts).
   * Falhas só vão a log: a rodada para sem avançar e a do dia seguinte refaz.
   */
  async detect(job: HistoryDetectJob): Promise<DetectOutcome> {
    try {
      const account = await this.detectable(job.accountId);
      if (!account) return 'SKIPPED';
      const authorId = account.connectedByUserId ?? (await oldestOwnerId(this.prisma.db, job.agencyId));
      if (!authorId) return 'SKIPPED';
      const adapter = this.insights.get(account.platform);
      const credentials = publishCredentials(await this.tokens.getCredentials(account.id));
      const page = await adapter.listNativePosts(credentials, {
        since: new Date(job.since),
        cursor: job.cursor,
        limit: HISTORY_PAGE_SIZE,
      });
      const ready = await this.readyPosts(account.id, page.posts);
      const ctx: NativeContext = {
        locationId: account.locationId,
        accountId: account.id,
        platform: account.platform,
        adapter,
        credentials,
        authorId,
      };
      let imported = job.imported;
      let latest = job.latest ? new Date(job.latest) : null;
      let skipped = 0;
      let budgetLeft = true;
      for (const post of ready) {
        if (imported >= HISTORY_DAILY_DETECT_LIMIT) {
          budgetLeft = false;
          break;
        }
        const outcome = await this.importPost(ctx, post);
        if (outcome.result === 'IMPORTED') imported += 1;
        else skipped += 1;
        if (!latest || post.publishedAt > latest) latest = post.publishedAt;
      }
      const more = page.nextCursor !== null;
      if (budgetLeft && more && imported < HISTORY_DAILY_DETECT_LIMIT) {
        await this.queue.enqueue(HISTORY_DETECT_JOB, {
          ...job,
          cursor: page.nextCursor,
          imported,
          latest: latest?.toISOString() ?? null,
        });
      } else if (budgetLeft && !more && latest) {
        const seen = latest;
        await this.prisma.tenantTransaction((tx) => markNativeSeen(tx, account.id, account.locationId, seen));
      }
      this.logger.log({
        msg: 'history_detect_page',
        locationId: job.locationId,
        accountId: account.id,
        imported,
        skipped,
        more: more && budgetLeft,
      });
      return { imported, skipped };
    } catch (error) {
      this.logger.warn({
        msg: 'history_detect_error',
        locationId: job.locationId,
        accountId: job.accountId,
        error: errorKind(error),
      });
      return 'SKIPPED';
    }
  }

  /**
   * Conta em que a detecção diária roda (HIS-04.2): `ACTIVE`, rede com adapter, ao menos uma
   * importação concluída e nenhuma em andamento. `since` = o mais recente conhecido, ou o início da
   * última importação concluída.
   */
  private async detectable(accountId: string) {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId },
      select: {
        id: true,
        locationId: true,
        platform: true,
        status: true,
        connectedByUserId: true,
        metricSync: { select: { nativeSeenAt: true } },
      },
    });
    if (!account || account.status !== 'ACTIVE' || !this.insights.supports(account.platform)) return null;
    const imports = await this.prisma.db.historyImport.findMany({
      where: { accountId: account.id },
      select: { status: true, startedAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    if (imports.some((i) => HISTORY_IMPORT_ACTIVE_STATUSES.includes(i.status))) return null;
    const finished = imports.find((i) => HISTORY_IMPORT_FINISHED_STATUSES.includes(i.status));
    if (!finished) return null;
    const since = account.metricSync?.nativeSeenAt ?? finished.startedAt ?? finished.createdAt;
    return { ...account, since };
  }

  // ── Passos ────────────────────────────────────────────────────────────────────────────────────

  /** Uma página de posts (HIS-02, HIS-03.1). */
  private async page(
    job: HistoryJob,
    row: ImportRow,
    adapter: SocialInsights,
    credentials: PublishCredentials,
  ): Promise<HistoryOutcome> {
    const since = startOfDayInTimeZone(row.since.toISOString().slice(0, 10), row.location.timezone);
    const page = await adapter.listNativePosts(credentials, {
      since,
      cursor: row.cursor,
      limit: HISTORY_PAGE_SIZE,
    });
    const ready = await this.readyPosts(row.accountId, page.posts);
    const ctx: NativeContext = {
      locationId: row.locationId,
      accountId: row.accountId,
      platform: row.account.platform,
      adapter,
      credentials,
      authorId: row.requestedBy,
      importId: row.id,
      importStartedAt: row.startedAt ?? row.createdAt,
    };
    let skipped = 0;
    let permissionMissing = false;
    for (const post of ready) {
      const outcome = await this.importPost(ctx, post);
      if (outcome.result === 'STOPPED') return this.skip(job, 'not_active');
      if (outcome.result === 'SKIPPED') skipped += 1;
      permissionMissing ||= outcome.permissionMissing;
    }
    const nextCursor = page.nextCursor ?? HISTORY_PAGES_DONE;
    const latest = latestOf(ready);
    // A página só avança se ninguém cancelou nem avançou antes (job repetido): cursor de partida. O
    // mais recente visto vai na mesma transação; o próximo passo só é enfileirado depois dela, e uma
    // falha ao enfileirar fica para a retomada (HIS-NF2), que acha a importação sem job pendente.
    const advanced = await this.prisma
      .tenantTransaction(async (tx) => {
        if (latest) await markNativeSeen(tx, row.accountId, row.locationId, latest);
        const { count } = await tx.historyImport.updateMany({
          where: { id: row.id, status: 'RUNNING', cursor: row.cursor },
          data: {
            cursor: nextCursor,
            postsFound: { increment: ready.length },
            postsSkipped: { increment: skipped },
            attempts: 0,
            ...(permissionMissing && { failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.PERMISSION_MISSING }),
          },
        });
        if (count === 0) throw new PageNotAdvanced();
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof PageNotAdvanced) return false;
        throw error;
      });
    this.log('history_page_done', job, {
      posts: ready.length,
      deferred: page.posts.length - ready.length,
      skipped,
      advanced,
    });
    if (!advanced) return 'SKIPPED';
    const next = nextCursor === HISTORY_PAGES_DONE ? HISTORY_ACCOUNT_DAYS_JOB : HISTORY_PAGE_JOB;
    await this.enqueueNext(job, next);
    return 'PAGE';
  }

  /**
   * Uma janela de `HISTORY_DAYS_WINDOW` dias do histórico diário da conta (HIS-03.4, HIS-03.5,
   * HIS-05.5) e, na última, o fim da importação. As janelas contam a partir do dia em que a
   * importação começou, então repetir ou retomar um passo pede sempre os mesmos dias.
   */
  private async days(
    job: HistoryJob,
    row: ImportRow,
    window: number,
    adapter: SocialInsights,
    credentials: PublishCredentials,
    now: Date,
  ): Promise<HistoryOutcome> {
    // Dias completos da rede: os últimos `HISTORY_DAYS` antes do dia de início.
    const today = metaDate(row.startedAt ?? now);
    const first = addDays(today, -HISTORY_DAYS + window * HISTORY_DAYS_WINDOW);
    const end = addDays(first, HISTORY_DAYS_WINDOW);
    const last = window >= HISTORY_DAYS_WINDOWS - 1;
    const history = await adapter.accountHistory(credentials, {
      since: metaDayStart(first),
      until: metaDayStart(last || end > today ? today : end),
    });
    const written = await this.prisma.tenantTransaction(async (tx) => {
      const dates = history.map((day) => dbDate(day.date));
      const existing = await tx.accountMetricsDaily.findMany({
        where: { accountId: row.accountId, date: { in: dates } },
      });
      const byDate = new Map(existing.map((e) => [e.date.toISOString().slice(0, 10), e]));
      let count = 0;
      for (const day of history) {
        const values = { reach: day.reach, views: day.views, followers: day.followers };
        if (values.reach === null && values.views === null && values.followers === null) continue;
        const current = byDate.get(day.date);
        if (!current) {
          await tx.accountMetricsDaily.create({
            data: {
              accountId: row.accountId,
              locationId: row.locationId,
              date: dbDate(day.date),
              ...values,
              collectedAt: now,
            },
          });
          count += 1;
          continue;
        }
        // Nunca sobrescreve o que a coleta diária gravou (HIS-03.4): só preenche o que falta.
        const fill = Object.fromEntries(
          Object.entries(values).filter(
            ([key, value]) => value !== null && current[key as keyof typeof values] === null,
          ),
        );
        if (Object.keys(fill).length === 0) continue;
        await tx.accountMetricsDaily.update({
          where: { accountId_date: { accountId: row.accountId, date: current.date } },
          data: fill,
        });
        count += 1;
      }
      return count;
    });
    if (!last) {
      const { count } = await this.prisma.db.historyImport.updateMany({
        where: { id: row.id, status: 'RUNNING', cursor: row.cursor },
        data: { cursor: historyDaysCursor(window + 1), daysImported: { increment: written }, attempts: 0 },
      });
      this.log('history_days_done', job, { window, days: written, advanced: count > 0 });
      if (count === 0) return 'SKIPPED';
      await this.enqueueNext(job, HISTORY_ACCOUNT_DAYS_JOB);
      return 'DAYS';
    }
    const fresh = await this.load(row.id);
    const status = fresh?.failureMessage ? 'PARTIAL' : 'DONE';
    const { count } = await this.prisma.db.historyImport.updateMany({
      where: { id: row.id, status: 'RUNNING', cursor: row.cursor },
      data: { status, daysImported: { increment: written }, attempts: 0, finishedAt: new Date() },
    });
    this.log('history_import_finished', job, { status, days: written, finished: count > 0 });
    return count > 0 ? status : 'SKIPPED';
  }

  /**
   * Posts da rede que podem entrar agora (HIS-02.2, HIS-04.3). Um destino do sistema ainda sem o id
   * definitivo — em envio (`PUBLISHING`, depois do ponto sem volta) ou TikTok publicado com o
   * `publish_id` à espera do id público (resolvido na coleta) — pode já estar na lista da rede com
   * outro id. Os posts da rede publicados a partir do envio mais antigo desses destinos (com folga
   * de relógio) esperam: o mais recente conhecido não passa deles, e a próxima detecção os pega já
   * com o id resolvido.
   */
  private async readyPosts(accountId: string, posts: NativePost[], now = new Date()): Promise<NativePost[]> {
    if (posts.length === 0) return posts;
    const pending = await this.prisma.db.postTarget.findMany({
      where: {
        accountId,
        post: { native: false },
        OR: [
          { status: 'PUBLISHING', sendStartedAt: { not: null } },
          {
            platform: 'TIKTOK',
            status: 'PUBLISHED',
            externalId: { not: null },
            publishedAt: { gte: new Date(now.getTime() - LADDER_END_MS) },
          },
        ],
      },
      select: {
        status: true,
        platform: true,
        externalId: true,
        options: true,
        sendStartedAt: true,
        publishedAt: true,
      },
    });
    let from: number | null = null;
    for (const target of pending) {
      // TikTok já resolvido (só dígitos) ou privado (nunca ganha id público, AGE-07.5): nada a esperar.
      if (
        target.status === 'PUBLISHED' &&
        (isTikTokVideoId(target.externalId!) || isPrivateVideo(target.platform, target.options))
      ) {
        continue;
      }
      const at = (target.sendStartedAt ?? target.publishedAt)?.getTime();
      if (at !== undefined && (from === null || at < from)) from = at;
    }
    if (from === null) return posts;
    const limit = from - PENDING_CLOCK_SLACK_MS;
    return posts.filter((post) => post.publishedAt.getTime() < limit);
  }

  // ── Post nativo ───────────────────────────────────────────────────────────────────────────────

  /**
   * Cria o post nativo com um destino `PUBLISHED`, as métricas e a capa (HIS-02.1 a HIS-02.4,
   * HIS-03.1, HIS-03.2). Já existente na conta (publicado pelo sistema, importado antes ou removido
   * do CRM) é ignorado (HIS-02.2, HIS-02.3, HIS-04.3). `OWN` = criado por esta mesma importação numa
   * tentativa anterior da página (não conta como ignorado).
   */
  private async importPost(
    ctx: NativeContext,
    post: NativePost,
  ): Promise<{ result: PostResult; permissionMissing: boolean }> {
    // Também pelos ids alternativos: o vídeo do Facebook publicado pelo sistema guarda o id do vídeo,
    // e a lista da rede traz o id do post da Página (HIS-02.2, HIS-04.3).
    const existing = await this.prisma.db.postTarget.findFirst({
      where: { accountId: ctx.accountId, externalId: { in: [post.externalId, ...(post.aliasIds ?? [])] } },
      select: { createdAt: true, post: { select: { native: true } } },
    });
    if (existing) {
      const own = ctx.importStartedAt && existing.post.native && existing.createdAt >= ctx.importStartedAt;
      return { result: own ? 'OWN' : 'SKIPPED', permissionMissing: false };
    }
    const { values, permissionMissing } = await this.metricsOf(ctx, post);
    const caption = cutCaption(post.caption);
    let created: { postId: string };
    try {
      created = await this.prisma.tenantTransaction(async (tx) => {
        const now = new Date();
        const row = await tx.post.create({
          data: {
            locationId: ctx.locationId,
            caption,
            searchText: normalizeSearch(caption),
            createdBy: ctx.authorId,
            native: true,
          },
          select: { id: true },
        });
        const target = await tx.postTarget.create({
          data: {
            postId: row.id,
            locationId: ctx.locationId,
            accountId: ctx.accountId,
            platform: ctx.platform,
            format: post.format,
            status: 'PUBLISHED',
            statusChangedAt: now,
            runAt: post.publishedAt,
            publishedAt: post.publishedAt,
            externalId: post.externalId,
            permalink: post.permalink,
          },
          select: { id: true },
        });
        if (values) {
          const nextAttemptAt = nextLadderAt(post.publishedAt, now);
          await this.collect.recordImport(
            tx,
            { id: target.id, locationId: ctx.locationId, accountId: ctx.accountId },
            values,
            now,
            { done: nextAttemptAt === null, nextAttemptAt },
          );
        }
        if (ctx.importId) {
          // Só enquanto a importação roda: cancelada no meio da página, o post não entra (desfaz a
          // transação). Assim uma reimportação logo depois nunca vê posts da cancelada criados
          // depois do seu início, e encontrados = importados + ignorados (HIS-01.5, HIS-01.6).
          const { count } = await tx.historyImport.updateMany({
            where: { id: ctx.importId, status: 'RUNNING' },
            data: { postsImported: { increment: 1 } },
          });
          if (count === 0) throw new ImportStopped();
        }
        return { postId: row.id };
      });
    } catch (error) {
      if (error instanceof ImportStopped) return { result: 'STOPPED', permissionMissing: false };
      // Outro job gravou o mesmo post no meio do caminho: já existe (HIS-NF2).
      if (isUniqueViolation(error)) return { result: 'SKIPPED', permissionMissing };
      throw error;
    }
    if (post.coverUrl) await this.attachCover(ctx, created.postId, post.coverUrl);
    return { result: 'IMPORTED', permissionMissing };
  }

  /**
   * Métricas do post na importação (seção 2): TikTok e YouTube trazem na lista; Instagram e
   * Facebook pedem `postMetrics`. Sem permissão de métricas, ficam as contagens da lista (se houver)
   * e a importação termina `PARTIAL`. Falha de autenticação ou temporária sobe para a página.
   */
  private async metricsOf(
    ctx: NativeContext,
    post: NativePost,
  ): Promise<{ values: MetricValues | null; permissionMissing: boolean }> {
    if (post.metrics && LIST_METRICS_PLATFORMS.includes(ctx.platform)) {
      return { values: post.metrics, permissionMissing: false };
    }
    try {
      const { resolved: _resolved, ...values } = await ctx.adapter.postMetrics(
        ctx.credentials,
        post.externalId,
        post.format,
        { privateVideo: false },
      );
      return { values, permissionMissing: false };
    } catch (error) {
      if (error instanceof InsightsPermissionError) return { values: post.metrics, permissionMissing: true };
      if (error instanceof InsightsTargetGoneError) return { values: post.metrics, permissionMissing: false };
      throw error;
    }
  }

  /**
   * Capa no storage (HIS-02.4, ADR-006): baixada pelo servidor com as defesas contra SSRF, até
   * 2 MB, JPEG, PNG ou WebP, chave gerada aqui, `imported = true` (fora da Mídia, HIS-02.5). Falha
   * não é erro: o post fica sem miniatura. A URL nunca vai a log.
   */
  private async attachCover(ctx: NativeContext, postId: string, url: string): Promise<void> {
    const assetId = randomUUID();
    const key = assetStorageKey(ctx.locationId, assetId);
    let stored = false;
    try {
      const { bytes, mime } = await safeFetch(
        url,
        {
          maxBytes: COVER_MAX_BYTES,
          timeoutMs: COVER_TIMEOUT_MS,
          maxRedirects: COVER_MAX_REDIRECTS,
          allowedMimes: COVER_MIMES,
          blockedAddresses: this.env.MCP_BLOCKED_ADDRESSES,
        },
        this.fetchDeps,
      );
      await this.storage.put(key, bytes, mime);
      stored = true;
      await this.prisma.tenantTransaction(async (tx) => {
        await tx.asset.create({
          data: {
            id: assetId,
            locationId: ctx.locationId,
            kind: 'IMAGE',
            fileName: `capa.${COVER_EXTENSIONS[mime] ?? 'jpg'}`,
            storageKey: key,
            mime,
            sizeBytes: BigInt(bytes.byteLength),
            status: 'READY',
            imported: true,
            createdBy: ctx.authorId,
          },
        });
        await tx.postMedia.create({
          data: { postId, locationId: ctx.locationId, assetId, position: 0 },
        });
      });
    } catch (error) {
      this.logger.warn({
        msg: 'history_cover_skipped',
        locationId: ctx.locationId,
        postId,
        error: errorKind(error),
      });
      if (stored) await this.storage.delete(key).catch(() => undefined);
    }
  }

  // ── Erros e fila ──────────────────────────────────────────────────────────────────────────────

  /**
   * Seção 2: autenticação → `FAILED` (reconexão, sem nova tentativa); permissão → `PARTIAL`;
   * temporário ou limite → nova tentativa com espera crescente, até 5 por página.
   */
  private async onError(job: HistoryJob, row: ImportRow, error: unknown): Promise<HistoryOutcome> {
    this.log('history_step_error', job, { error: errorKind(error) });
    if (error instanceof HistoryStop) return this.finish(job, row.id, error.status, error.reason);
    if (error instanceof ProviderAuthError) {
      if (row.account.status === 'ACTIVE') await this.markNeedsReauth(row.accountId, error);
      return this.finish(job, row.id, 'FAILED', 'NEEDS_REAUTH');
    }
    if (error instanceof AccountNotUsableError) {
      return this.finish(
        job,
        row.id,
        'FAILED',
        error.status === 'NEEDS_REAUTH' ? 'NEEDS_REAUTH' : 'ACCOUNT_UNAVAILABLE',
      );
    }
    if (error instanceof InsightsNotConfiguredError) {
      return this.finish(job, row.id, 'FAILED', 'PLATFORM_UNAVAILABLE');
    }
    if (error instanceof InsightsPermissionError) {
      return this.finish(job, row.id, 'PARTIAL', 'PERMISSION_MISSING');
    }
    const attempts = row.attempts + 1;
    if (attempts >= HISTORY_MAX_ATTEMPTS) return this.finish(job, row.id, 'FAILED', 'PLATFORM_UNAVAILABLE');
    const { count } = await this.prisma.db.historyImport.updateMany({
      where: { id: row.id, status: 'RUNNING', cursor: row.cursor },
      data: { attempts },
    });
    if (count === 0) return 'SKIPPED';
    const delayMin = HISTORY_RETRY_DELAYS_MIN[attempts - 1] ?? HISTORY_RETRY_DELAYS_MIN.at(-1)!;
    const name = historyDaysWindow(row.cursor) === null ? HISTORY_PAGE_JOB : HISTORY_ACCOUNT_DAYS_JOB;
    await this.enqueueNext(job, name, delayMin * 60_000);
    return 'RETRY';
  }

  private async finish(
    job: HistoryJob,
    importId: string,
    status: 'FAILED' | 'PARTIAL',
    reason: HistoryImportFailure,
  ): Promise<HistoryOutcome> {
    const { count } = await this.prisma.db.historyImport.updateMany({
      where: { id: importId, status: { in: [...HISTORY_IMPORT_ACTIVE_STATUSES] } },
      data: { status, failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES[reason], finishedAt: new Date() },
    });
    this.log('history_import_finished', job, { status, reason, finished: count > 0 });
    return count > 0 ? status : 'SKIPPED';
  }

  /** O `jobId` do passo seguinte sai do `updated_at` que acabou de ser gravado. */
  private async enqueueNext(job: HistoryJob, name: string, delayMs = 0): Promise<void> {
    const row = await this.prisma.db.historyImport.findFirst({
      where: { id: job.importId },
      select: { updatedAt: true },
    });
    if (!row) return;
    await this.queue.enqueue(
      name,
      { agencyId: job.agencyId, locationId: job.locationId, importId: job.importId },
      historyStepJobId(job.importId, row.updatedAt),
      delayMs,
    );
  }

  /** A regra da spec 01: todas as contas do grant vão para `NEEDS_REAUTH`. */
  private async markNeedsReauth(accountId: string, error: ProviderAuthError): Promise<void> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId },
      select: { grantId: true },
    });
    if (account?.grantId) await this.health.markGrantNeedsReauth(account.grantId, error.reason);
  }

  private load(importId: string): Promise<ImportRow | null> {
    return this.prisma.db.historyImport.findFirst({
      where: { id: importId },
      include: {
        account: { select: { id: true, platform: true, status: true } },
        location: { select: { timezone: true } },
      },
    });
  }

  private skip(job: HistoryJob, reason: string): HistoryOutcome {
    this.log('history_step_skipped', job, { reason });
    return 'SKIPPED';
  }

  /** Só ids, contagens e o tipo do erro (HIS-05.6). */
  private log(msg: string, job: HistoryJob, extra: Record<string, unknown>) {
    this.logger.log({ msg, locationId: job.locationId, importId: job.importId, ...extra });
  }
}
