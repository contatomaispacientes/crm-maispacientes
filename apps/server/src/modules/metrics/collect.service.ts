import {
  addDays,
  collaboratorsOf,
  dueMetricStage,
  fromZonedParts,
  localDate,
  METRIC_MAX_FAILURES,
  type MetricLadderStage,
  type MetricStage,
  type MetricSyncError,
  metricRetryDelayMin,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import type { PublishCredentials } from '../../integrations/social/publishers/social-publisher';
import {
  InsightsNotConfiguredError,
  InsightsPermissionError,
  InsightsTargetGoneError,
  lastCompleteMetaDays,
  type MetricValues,
  type SocialInsights,
} from '../../integrations/social/insights/social-insights';
import { InsightsRegistry } from '../../integrations/social/insights/insights-registry';
import { ProviderAuthError, ProviderTemporaryError } from '../../integrations/social/social-provider';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AccountNotUsableError, GrantTokensService } from '../connections/grant-tokens.service';
import { ConnectionHealthService } from '../connections/health.service';
import { releaseImportedCovers } from '../history/history-store';
import { errorKind, publishCredentials } from '../posts/publish-target.loader';
import type { CollectAccountJob, CollectPostJob } from './metrics-queue';

const MINUTE_MS = 60_000;
/** Espera do destino quando a rede não tem app configurado neste ambiente (revisão da spec 10). */
const NOT_CONFIGURED_WAIT_MS = 24 * 60 * MINUTE_MS;

/** TikTok publicado como "só eu" (`options.privacy`, AGE-07.5): a rede não tem métricas dele. */
export const isPrivateVideo = (platform: string, options: unknown): boolean =>
  platform === 'TIKTOK' &&
  typeof options === 'object' &&
  options !== null &&
  (options as { privacy?: unknown }).privacy === 'SELF_ONLY';

/** Hora local da próxima coleta diária (seção 4.5). */
export const ACCOUNT_COLLECT_HOUR = 6;

/** Resultado de uma coleta, para log e testes. */
export type CollectOutcome =
  | 'COLLECTED'
  | 'SKIPPED'
  | 'RETRY'
  | 'EXHAUSTED'
  | 'GONE'
  | 'PERMISSION_MISSING'
  | 'NEEDS_REAUTH'
  | 'ACCOUNT_NOT_USABLE'
  | 'NOT_CONFIGURED';

/** Próximo 06:00 local estritamente depois de `now` (seção 4.5). */
export function nextAccountRunAt(now: Date, timeZone: string): Date {
  const today = localDate(now, timeZone);
  for (const date of [today, addDays(today, 1)]) {
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    const at = fromZonedParts({ year, month, day, hour: ACCOUNT_COLLECT_HOUR, minute: 0 }, timeZone);
    if (at > now) return at;
  }
  throw new Error('próxima coleta diária não encontrada');
}

/** Coluna `date` (Postgres `date`) a partir de `YYYY-MM-DD`. */
const dbDate = (date: string) => new Date(`${date}T00:00:00.000Z`);

/** Erro temporário da rede → código guardado na sincronização. */
const temporaryCode = (error: ProviderTemporaryError): MetricSyncError =>
  error.kind === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'TEMPORARY';

/**
 * Coleta de métricas no worker (spec 04, seção 4.5), sempre no contexto do tenant do job (RLS):
 * o job traz só ids, a coleta relê tudo sob RLS e pede o token na hora (MET-NF3). Nenhuma nova
 * tentativa é do BullMQ: a espera fica no banco e o sweep do scheduler manda o próximo job.
 */
@Injectable()
export class MetricsCollectService {
  private readonly logger = new Logger('MetricsCollect');

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly tokens: GrantTokensService,
    private readonly health: ConnectionHealthService,
    private readonly insights: InsightsRegistry,
  ) {}

  /** Job `collect-post` (MET-01). */
  async collectPost(job: CollectPostJob, now = new Date()): Promise<CollectOutcome> {
    const target = await this.prisma.db.postTarget.findFirst({
      where: { id: job.targetId },
      select: {
        id: true,
        locationId: true,
        accountId: true,
        platform: true,
        format: true,
        status: true,
        publishedAt: true,
        externalId: true,
        options: true,
        post: { select: { deletedAt: true } },
        metrics: {
          select: { stage: true, collectedAt: true, failures: true, nextAttemptAt: true, done: true },
        },
      },
    });
    // Outra sub-conta (RLS), destino sumido ou fora do escopo da coleta: nada a fazer.
    if (
      !target ||
      target.status !== 'PUBLISHED' ||
      !target.publishedAt ||
      !target.externalId ||
      !this.insights.supports(target.platform)
    ) {
      return this.skip(job, 'not_collectable');
    }
    const metric = target.metrics;
    if (metric?.done) return this.skip(job, 'done');
    // MET-01.8: post apagado no sistema não é coletado; `done` tira o destino do sweep.
    if (target.post.deletedAt) {
      await this.upsertPostMetric(this.prisma.db, target, { done: true, nextAttemptAt: null });
      return this.skip(job, 'post_deleted');
    }
    if (metric?.nextAttemptAt && metric.nextAttemptAt > now) return this.skip(job, 'waiting');
    // Marco ainda devido (MET-01.1, MET-01.3): job atrasado de um marco já superado é ignorado. A
    // coleta da importação (`IMPORT`) vale pelos marcos já alcançados no dia dela (HIS-03.2).
    const due = dueMetricStage(target.publishedAt, now, metric?.stage ?? null, metric?.collectedAt ?? null);
    if (due !== job.stage) {
      return this.skip(job, 'stage_not_due');
    }

    try {
      // Antes do token: rede sem app configurado não renova token nem repete a cada ciclo.
      const adapter = this.insights.get(target.platform);
      const credentials = publishCredentials(await this.tokens.getCredentials(target.accountId, now));
      const { resolved, ...values } = await adapter.postMetrics(
        credentials,
        target.externalId,
        target.format,
        { privateVideo: isPrivateVideo(target.platform, target.options) },
      );
      await this.savePost(
        target,
        job.stage,
        values,
        now,
        resolved && { from: target.externalId, ...resolved },
      );
      this.log('metrics_post_collected', job, { stage: job.stage, resolved: Boolean(resolved) });
      // COL-03.1: depois das métricas, o status dos convites, só com colaboradores (COL-NF1).
      await this.syncCollabInvites(job, adapter, credentials, target, now);
      return 'COLLECTED';
    } catch (error) {
      return this.onPostError(job, target, metric?.failures ?? 0, error, now);
    }
  }

  /**
   * COL-03.1, COL-03.3, COL-NF1: uma chamada a mais por coleta de destino do Instagram com
   * colaboradores; upsert por @ da opção, e o @ que não voltou fica `UNKNOWN`. Falha só vai ao log
   * (sem token nem payload): o último status continua e a coleta das métricas não muda.
   */
  private async syncCollabInvites(
    job: CollectPostJob,
    adapter: SocialInsights,
    credentials: PublishCredentials,
    target: { id: string; locationId: string; platform: string; externalId: string | null; options: unknown },
    now: Date,
  ): Promise<void> {
    const handles = collaboratorsOf(target.options);
    if (target.platform !== 'INSTAGRAM' || handles.length === 0 || !target.externalId) return;
    if (!adapter.collabInvites) return;
    try {
      const invites = await adapter.collabInvites(credentials, target.externalId);
      const statusOf = new Map(invites.map((invite) => [invite.username, invite.status]));
      await this.prisma.tenantTransaction(async (tx) => {
        for (const username of handles) {
          const status = statusOf.get(username) ?? 'UNKNOWN';
          await tx.postCollaborator.upsert({
            where: { targetId_username: { targetId: target.id, username } },
            create: { targetId: target.id, locationId: target.locationId, username, status, checkedAt: now },
            update: { status, checkedAt: now },
          });
        }
      });
      this.log('collab_invites_read', job, { invites: handles.length });
    } catch (error) {
      this.log('collab_invites_error', job, { error: errorKind(error) });
    }
  }

  /** Job `collect-account` (MET-02). */
  async collectAccount(job: CollectAccountJob, now = new Date()): Promise<CollectOutcome> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: job.accountId },
      select: {
        id: true,
        locationId: true,
        platform: true,
        status: true,
        location: { select: { timezone: true } },
        metricSync: { select: { nextRunAt: true, failures: true } },
      },
    });
    if (!account || account.status !== 'ACTIVE' || !this.insights.supports(account.platform)) {
      return this.skip(job, 'not_collectable');
    }
    // Já coletada (outro job da mesma janela): o `next_run_at` ainda está no futuro.
    if (account.metricSync && account.metricSync.nextRunAt > now) return this.skip(job, 'not_due');
    const timeZone = account.location.timezone;

    try {
      // Antes do token: rede sem app configurado não renova token nem repete a cada ciclo.
      const adapter = this.insights.get(account.platform);
      const credentials = await this.tokens.getCredentials(account.id, now);
      // Dias completos da rede pedidos (spec 10, 4.2): Meta 2, YouTube 5, TikTok 0. Com 0 a janela
      // fica vazia e a chamada traz só os seguidores (MTY-02.1).
      const { since, until } = lastCompleteMetaDays(now, adapter.dailyWindowDays);
      const result = await adapter.accountMetrics(publishCredentials(credentials), since, until);
      await this.prisma.tenantTransaction(async (tx) => {
        // Upsert por coluna (seção 4.2): a foto de seguidores não apaga o alcance do mesmo dia.
        const today = dbDate(localDate(now, timeZone));
        await tx.accountMetricsDaily.upsert({
          where: { accountId_date: { accountId: account.id, date: today } },
          create: {
            accountId: account.id,
            locationId: account.locationId,
            date: today,
            followers: result.followers,
            collectedAt: now,
          },
          update: { followers: result.followers, collectedAt: now },
        });
        for (const day of result.days) {
          const date = dbDate(day.date);
          await tx.accountMetricsDaily.upsert({
            where: { accountId_date: { accountId: account.id, date } },
            create: {
              accountId: account.id,
              locationId: account.locationId,
              date,
              reach: day.reach,
              views: day.views,
              collectedAt: now,
            },
            update: { reach: day.reach, views: day.views, collectedAt: now },
          });
        }
        // Seguidores gravados, mas a série diária sem permissão (YouTube sem a Analytics): o alerta
        // de permissão fica, sem reconexão (MTY-01.3).
        await this.upsertSync(tx, account, {
          lastSuccessAt: now,
          nextRunAt: nextAccountRunAt(now, timeZone),
          failures: 0,
          lastError: result.permissionMissing ? 'PERMISSION_MISSING' : null,
          lastErrorAt: result.permissionMissing ? now : null,
        });
      });
      this.log('metrics_account_collected', job, {
        days: result.days.length,
        permissionMissing: Boolean(result.permissionMissing),
      });
      return result.permissionMissing ? 'PERMISSION_MISSING' : 'COLLECTED';
    } catch (error) {
      return this.onAccountError(job, account, timeZone, error, now);
    }
  }

  /**
   * Métricas de um post importado da rede (spec 15, HIS-03.1, HIS-03.2), na transação que cria o
   * destino: o mesmo caminho de gravação da coleta, com o marco `IMPORT`. Post com menos de 7 dias
   * segue a escada (`done = false`, `nextAttemptAt` no próximo marco); com 7 dias ou mais, o valor é
   * o final (`done = true`).
   */
  async recordImport(
    tx: TenantTx,
    target: PostRef,
    values: MetricValues,
    now: Date,
    next: { done: boolean; nextAttemptAt: Date | null },
  ): Promise<void> {
    const snapshot = { collectedAt: now, ...values };
    await tx.postMetricSnapshot.upsert({
      where: { targetId_stage: { targetId: target.id, stage: 'IMPORT' } },
      create: { targetId: target.id, locationId: target.locationId, stage: 'IMPORT', ...snapshot },
      update: snapshot,
    });
    await this.upsertPostMetric(tx, target, {
      ...values,
      stage: 'IMPORT',
      collectedAt: now,
      failures: 0,
      nextAttemptAt: next.nextAttemptAt,
      lastError: null,
      done: next.done,
    });
    await this.upsertSync(
      tx,
      { id: target.accountId, locationId: target.locationId },
      { lastSuccessAt: now, lastError: null, lastErrorAt: null },
      now,
    );
  }

  // ── Post ──────────────────────────────────────────────────────────────────────────────────────

  private async savePost(
    target: PostRef,
    stage: MetricLadderStage,
    values: MetricValues,
    now: Date,
    resolved?: { from: string; externalId: string; permalink: string | null },
  ) {
    await this.prisma.tenantTransaction(async (tx) => {
      // TikTok: o `publish_id` guardado vira o id do vídeo (e o link, se a rede deu); só se o
      // destino ainda tem o id antigo (outro job pode ter resolvido antes).
      if (resolved) {
        await this.releaseNativeDuplicate(tx, target, resolved.externalId, now);
        await tx.postTarget.updateMany({
          where: { id: target.id, externalId: resolved.from },
          data: {
            externalId: resolved.externalId,
            ...(resolved.permalink ? { permalink: resolved.permalink } : {}),
          },
        });
      }
      const snapshot = { collectedAt: now, ...values };
      await tx.postMetricSnapshot.upsert({
        where: { targetId_stage: { targetId: target.id, stage } },
        create: { targetId: target.id, locationId: target.locationId, stage, ...snapshot },
        update: snapshot,
      });
      await this.upsertPostMetric(tx, target, {
        ...values,
        stage,
        collectedAt: now,
        failures: 0,
        nextAttemptAt: null,
        lastError: null,
        done: stage === 'T7D',
      });
      await this.upsertSync(
        tx,
        { id: target.accountId, locationId: target.locationId },
        { lastSuccessAt: now, lastError: null, lastErrorAt: null },
        now,
      );
    });
  }

  /**
   * Spec 15 (HIS-02.2): o vídeo do TikTok que entrou como post nativo antes de o `publish_id` do
   * destino do sistema ser resolvido sai do CRM (apagado logicamente, sem coleta e sem a capa) e
   * libera o id público, na mesma transação, antes de o destino do sistema assumir o id (o índice
   * único por conta e `external_id` recusaria). Um destino que não é nativo fica como está.
   */
  private async releaseNativeDuplicate(tx: TenantTx, target: PostRef, externalId: string, now: Date) {
    const duplicate = await tx.postTarget.findFirst({
      where: {
        accountId: target.accountId,
        externalId,
        id: { not: target.id },
        post: { native: true },
      },
      select: { id: true, postId: true },
    });
    if (!duplicate) return;
    await tx.post.updateMany({
      where: { id: duplicate.postId, deletedAt: null },
      data: { deletedAt: now },
    });
    await tx.postTarget.update({ where: { id: duplicate.id }, data: { externalId: null } });
    await tx.postMetric.updateMany({
      where: { targetId: duplicate.id },
      data: { done: true, nextAttemptAt: null },
    });
    await releaseImportedCovers(tx, duplicate.postId);
    this.logger.log({
      msg: 'native_duplicate_released',
      locationId: target.locationId,
      targetId: target.id,
      nativePostId: duplicate.postId,
    });
  }

  private async onPostError(
    job: CollectPostJob,
    target: PostRef,
    failures: number,
    error: unknown,
    now: Date,
  ): Promise<CollectOutcome> {
    this.log('metrics_post_error', job, { stage: job.stage, error: errorKind(error) });
    // Sem nova tentativa agendada: o sweep só volta quando a conta estiver ACTIVE. O
    // `next_attempt_at` muda mesmo assim, para o job da volta ter `jobId` novo (o concluído fica 24 h).
    if (error instanceof InsightsNotConfiguredError) {
      // Sem app da rede neste ambiente: espera longa, sem token nem escada (revisão da spec 10).
      await this.recordSyncError(target, 'TEMPORARY', now);
      await this.upsertPostMetric(this.prisma.db, target, {
        nextAttemptAt: new Date(now.getTime() + NOT_CONFIGURED_WAIT_MS),
        lastError: 'TEMPORARY',
      });
      return 'NOT_CONFIGURED';
    }
    if (error instanceof AccountNotUsableError) {
      await this.upsertPostMetric(this.prisma.db, target, { nextAttemptAt: now });
      return 'ACCOUNT_NOT_USABLE';
    }
    if (error instanceof ProviderAuthError) {
      await this.markNeedsReauth(target.accountId, error);
      await this.recordSyncError(target, 'AUTH', now);
      await this.upsertPostMetric(this.prisma.db, target, { nextAttemptAt: now, lastError: 'AUTH' });
      return 'NEEDS_REAUTH';
    }
    if (error instanceof InsightsTargetGoneError) {
      // MET-01.7: para de coletar e mantém o último valor.
      await this.upsertPostMetric(this.prisma.db, target, { done: true, nextAttemptAt: null });
      return 'GONE';
    }
    // MET-01.6: falta de permissão não muda a conta; fica registrada na sincronização. O marco
    // segue a mesma escada de espera, para não consultar a rede a cada ciclo do sweep.
    const code: MetricSyncError =
      error instanceof InsightsPermissionError
        ? 'PERMISSION_MISSING'
        : error instanceof ProviderTemporaryError
          ? temporaryCode(error)
          : 'TEMPORARY';
    await this.recordSyncError(target, code, now);

    // MET-01.4: espera crescente; a 5ª falha encerra o marco sem valores novos.
    const next = failures + 1;
    const delay = metricRetryDelayMin(next);
    if (delay === null || next >= METRIC_MAX_FAILURES) {
      await this.upsertPostMetric(this.prisma.db, target, {
        stage: job.stage,
        failures: 0,
        nextAttemptAt: null,
        lastError: code,
        done: job.stage === 'T7D',
      });
      return code === 'PERMISSION_MISSING' ? 'PERMISSION_MISSING' : 'EXHAUSTED';
    }
    await this.upsertPostMetric(this.prisma.db, target, {
      failures: next,
      nextAttemptAt: new Date(now.getTime() + delay * MINUTE_MS),
      lastError: code,
    });
    return code === 'PERMISSION_MISSING' ? 'PERMISSION_MISSING' : 'RETRY';
  }

  private async upsertPostMetric(
    client: TenantTx | AppPrismaService['db'],
    target: PostRef,
    data: PostMetricData,
  ): Promise<void> {
    await client.postMetric.upsert({
      where: { targetId: target.id },
      create: { targetId: target.id, locationId: target.locationId, ...data },
      update: data,
    });
  }

  // ── Conta ─────────────────────────────────────────────────────────────────────────────────────

  private async onAccountError(
    job: CollectAccountJob,
    account: AccountRef & { metricSync: { failures: number } | null },
    timeZone: string,
    error: unknown,
    now: Date,
  ): Promise<CollectOutcome> {
    this.log('metrics_account_error', job, { error: errorKind(error) });
    if (error instanceof AccountNotUsableError) return 'ACCOUNT_NOT_USABLE';
    const tomorrow = nextAccountRunAt(now, timeZone);
    if (error instanceof InsightsNotConfiguredError) {
      // Sem app da rede neste ambiente: só amanhã, sem token nem escada (revisão da spec 10).
      await this.upsertSync(this.prisma.db, account, {
        nextRunAt: tomorrow,
        failures: 0,
        lastError: 'TEMPORARY',
        lastErrorAt: now,
      });
      return 'NOT_CONFIGURED';
    }
    if (error instanceof ProviderAuthError) {
      await this.markNeedsReauth(account.id, error);
      await this.upsertSync(this.prisma.db, account, {
        nextRunAt: tomorrow,
        failures: 0,
        lastError: 'AUTH',
        lastErrorAt: now,
      });
      return 'NEEDS_REAUTH';
    }
    if (error instanceof InsightsPermissionError) {
      await this.upsertSync(this.prisma.db, account, {
        nextRunAt: tomorrow,
        failures: 0,
        lastError: 'PERMISSION_MISSING',
        lastErrorAt: now,
      });
      return 'PERMISSION_MISSING';
    }
    const code = error instanceof ProviderTemporaryError ? temporaryCode(error) : 'TEMPORARY';
    const next = (account.metricSync?.failures ?? 0) + 1;
    const delay = metricRetryDelayMin(next);
    const exhausted = delay === null || next >= METRIC_MAX_FAILURES;
    await this.upsertSync(this.prisma.db, account, {
      nextRunAt: exhausted ? tomorrow : new Date(now.getTime() + delay * MINUTE_MS),
      failures: exhausted ? 0 : next,
      lastError: code,
      lastErrorAt: now,
    });
    return exhausted ? 'EXHAUSTED' : 'RETRY';
  }

  // ── Comum ─────────────────────────────────────────────────────────────────────────────────────

  /** `metric_syncs` da conta; sem linha, cria com a coleta diária devida agora (o sweep a pega). */
  private async upsertSync(
    client: TenantTx | AppPrismaService['db'],
    account: AccountRef,
    data: SyncData,
    now = new Date(),
  ): Promise<void> {
    await client.metricSync.upsert({
      where: { accountId: account.id },
      create: { accountId: account.id, locationId: account.locationId, nextRunAt: now, ...data },
      update: data,
    });
  }

  private recordSyncError(target: PostRef, code: MetricSyncError, now: Date) {
    return this.upsertSync(
      this.prisma.db,
      { id: target.accountId, locationId: target.locationId },
      { lastError: code, lastErrorAt: now },
      now,
    );
  }

  /** MET-01.5: a regra da spec 01 (todas as contas do grant vão para `NEEDS_REAUTH`). */
  private async markNeedsReauth(accountId: string, error: ProviderAuthError): Promise<void> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId },
      select: { grantId: true },
    });
    if (account?.grantId) await this.health.markGrantNeedsReauth(account.grantId, error.reason);
  }

  private skip(job: CollectPostJob | CollectAccountJob, reason: string): CollectOutcome {
    this.log('metrics_skipped', job, { reason });
    return 'SKIPPED';
  }

  /** Só ids e o tipo do erro: nunca token, mensagem da rede ou valores (MET-NF3). */
  private log(msg: string, job: CollectPostJob | CollectAccountJob, extra: Record<string, unknown>) {
    this.logger.log({
      msg,
      locationId: job.locationId,
      ...('targetId' in job ? { targetId: job.targetId } : { accountId: job.accountId }),
      ...extra,
    });
  }
}

interface PostRef {
  id: string;
  locationId: string;
  accountId: string;
}

interface AccountRef {
  id: string;
  locationId: string;
}

type PostMetricData = Partial<MetricValues> & {
  stage?: MetricStage;
  collectedAt?: Date;
  failures?: number;
  nextAttemptAt?: Date | null;
  lastError?: MetricSyncError | null;
  done?: boolean;
};

type SyncData = {
  lastSuccessAt?: Date;
  nextRunAt?: Date;
  failures?: number;
  lastError?: MetricSyncError | null;
  lastErrorAt?: Date | null;
};
