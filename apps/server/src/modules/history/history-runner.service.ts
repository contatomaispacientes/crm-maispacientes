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
import { MetricsCollectService } from '../metrics/collect.service';
import type { CollectAccountJob } from '../metrics/metrics-queue';
import { isUniqueViolation } from '../posts/occurrences';
import { errorKind, publishCredentials } from '../posts/publish-target.loader';
import {
  HISTORY_ACCOUNT_DAYS_JOB,
  HISTORY_PAGE_JOB,
  type HistoryJob,
  HistoryQueue,
  historyStepJobId,
} from './history-queue';
import { dbDate, HISTORY_PAGES_DONE, oldestOwnerId } from './history-store';

/** Transporte e resolvedor do download da capa: os testes trocam por um servidor local. */
export const HISTORY_SAFE_FETCH_DEPS = Symbol('HISTORY_SAFE_FETCH_DEPS');

/** Posts por página (um job cada, HIS-NF1). */
export const HISTORY_PAGE_SIZE = 25;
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

export type HistoryOutcome = 'PAGE' | 'DONE' | 'PARTIAL' | 'FAILED' | 'RETRY' | 'SKIPPED';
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

type PostResult = 'IMPORTED' | 'SKIPPED' | 'OWN';

type ImportRow = HistoryImport & {
  account: { id: string; platform: SocialPlatform; status: string };
  location: { timezone: string };
};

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
      return row.cursor === HISTORY_PAGES_DONE
        ? await this.days(job, row, adapter, credentials, now)
        : await this.page(job, row, adapter, credentials);
    } catch (error) {
      return this.onError(job, row, error);
    }
  }

  /**
   * Detecção diária de novos posts nativos (HIS-04), depois da coleta diária da conta: só com uma
   * importação concluída e nenhuma em andamento (HIS-04.2), a partir do mais recente conhecido,
   * até 50 por dia. Falhas só vão a log: a coleta diária já registra o estado da conta.
   */
  async detectNew(job: CollectAccountJob): Promise<DetectOutcome> {
    try {
      const account = await this.prisma.db.socialAccount.findFirst({
        where: { id: job.accountId },
        select: {
          id: true,
          locationId: true,
          platform: true,
          status: true,
          connectedByUserId: true,
          metricSync: { select: { nativeSeenAt: true } },
        },
      });
      if (!account || account.status !== 'ACTIVE' || !this.insights.supports(account.platform)) {
        return 'SKIPPED';
      }
      const imports = await this.prisma.db.historyImport.findMany({
        where: { accountId: account.id },
        select: { status: true, startedAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      });
      if (imports.some((i) => HISTORY_IMPORT_ACTIVE_STATUSES.includes(i.status))) return 'SKIPPED';
      const finished = imports.find((i) => HISTORY_IMPORT_FINISHED_STATUSES.includes(i.status));
      if (!finished) return 'SKIPPED';

      const since = account.metricSync?.nativeSeenAt ?? finished.startedAt ?? finished.createdAt;
      const authorId = account.connectedByUserId ?? (await oldestOwnerId(this.prisma.db, job.agencyId));
      if (!authorId) return 'SKIPPED';
      const adapter = this.insights.get(account.platform);
      const credentials = publishCredentials(await this.tokens.getCredentials(account.id));
      const { posts } = await adapter.listNativePosts(credentials, {
        since,
        cursor: null,
        limit: HISTORY_DAILY_DETECT_LIMIT,
      });
      const ctx: NativeContext = {
        locationId: account.locationId,
        accountId: account.id,
        platform: account.platform,
        adapter,
        credentials,
        authorId,
      };
      let imported = 0;
      let skipped = 0;
      for (const post of posts.slice(0, HISTORY_DAILY_DETECT_LIMIT)) {
        if ((await this.importPost(ctx, post)).result === 'IMPORTED') imported += 1;
        else skipped += 1;
      }
      await this.markSeen(account.id, account.locationId, posts);
      this.logger.log({
        msg: 'history_detect_done',
        locationId: job.locationId,
        accountId: account.id,
        imported,
        skipped,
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
    for (const post of page.posts) {
      const outcome = await this.importPost(ctx, post);
      if (outcome.result === 'SKIPPED') skipped += 1;
      permissionMissing ||= outcome.permissionMissing;
    }
    const nextCursor = page.nextCursor ?? HISTORY_PAGES_DONE;
    // A página só avança se ninguém cancelou nem avançou antes (job repetido): cursor de partida.
    const advanced = await this.prisma.tenantTransaction(async (tx) => {
      const { count } = await tx.historyImport.updateMany({
        where: { id: row.id, status: 'RUNNING', cursor: row.cursor },
        data: {
          cursor: nextCursor,
          postsFound: { increment: page.posts.length },
          postsSkipped: { increment: skipped },
          attempts: 0,
          ...(permissionMissing && { failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.PERMISSION_MISSING }),
        },
      });
      return count > 0;
    });
    await this.markSeen(row.accountId, row.locationId, page.posts);
    this.log('history_page_done', job, { posts: page.posts.length, skipped, advanced });
    if (!advanced) return 'SKIPPED';
    const next = nextCursor === HISTORY_PAGES_DONE ? HISTORY_ACCOUNT_DAYS_JOB : HISTORY_PAGE_JOB;
    await this.enqueueNext(job, next);
    return 'PAGE';
  }

  /** Histórico diário da conta (HIS-03.4, HIS-03.5) e o fim da importação. */
  private async days(
    job: HistoryJob,
    row: ImportRow,
    adapter: SocialInsights,
    credentials: PublishCredentials,
    now: Date,
  ): Promise<HistoryOutcome> {
    // Dias completos da rede: os últimos `HISTORY_DAYS` antes de hoje.
    const today = metaDate(now);
    const history = await adapter.accountHistory(credentials, {
      since: metaDayStart(addDays(today, -HISTORY_DAYS)),
      until: metaDayStart(today),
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
    const fresh = await this.load(row.id);
    const status = fresh?.failureMessage ? 'PARTIAL' : 'DONE';
    const { count } = await this.prisma.db.historyImport.updateMany({
      where: { id: row.id, status: 'RUNNING', cursor: HISTORY_PAGES_DONE },
      data: { status, daysImported: written, attempts: 0, finishedAt: new Date() },
    });
    this.log('history_import_finished', job, { status, days: written, finished: count > 0 });
    return count > 0 ? status : 'SKIPPED';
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
    const existing = await this.prisma.db.postTarget.findFirst({
      where: { accountId: ctx.accountId, externalId: post.externalId },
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
          await tx.historyImport.update({
            where: { id: ctx.importId },
            data: { postsImported: { increment: 1 } },
          });
        }
        return { postId: row.id };
      });
    } catch (error) {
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

  /** `metric_syncs.native_seen_at` = o `published_at` mais recente visto (HIS-04.1). */
  private async markSeen(accountId: string, locationId: string, posts: readonly NativePost[]): Promise<void> {
    if (posts.length === 0) return;
    const latest = new Date(Math.max(...posts.map((p) => p.publishedAt.getTime())));
    await this.prisma.tenantTransaction(async (tx) => {
      const sync = await tx.metricSync.findUnique({ where: { accountId }, select: { nativeSeenAt: true } });
      if (!sync) {
        // Sem sincronização ainda: nasce com a coleta diária devida agora, como na coleta.
        await tx.metricSync.create({
          data: { accountId, locationId, nextRunAt: new Date(), nativeSeenAt: latest },
        });
        return;
      }
      if (sync.nativeSeenAt && sync.nativeSeenAt >= latest) return;
      await tx.metricSync.update({ where: { accountId }, data: { nativeSeenAt: latest } });
    });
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
    const name = row.cursor === HISTORY_PAGES_DONE ? HISTORY_ACCOUNT_DAYS_JOB : HISTORY_PAGE_JOB;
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
      historyStepJobId(name, job.importId, row.updatedAt),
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
