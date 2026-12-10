import {
  type AuditAction,
  POST_FAILURE_MESSAGES,
  type PostFailureMessageKey,
  type PostFailureReason,
  type PostFormat,
  type PostHoldReason,
  type SocialPlatform,
  validateTarget,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import type { Prisma } from '../../generated/prisma/client';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import {
  type PublishMedia,
  type PublishResult,
  type PublishState,
  type PublishTarget,
  ProviderRejectedError,
  type VerifyResult,
} from '../../integrations/social/publishers/social-publisher';
import { ProviderAuthError, ProviderTemporaryError } from '../../integrations/social/social-provider';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccountNotUsableError, GrantTokensService } from '../connections/grant-tokens.service';
import { ConnectionHealthService } from '../connections/health.service';
import { assetStorageKey } from '../media/asset-key';
import type { PublishJob } from './publish-queue';

/** Espera de cada nova tentativa automática, em minutos (Regra 8, AGE-08.1). */
export const RETRY_DELAYS_MIN = [1, 2, 5, 10, 30] as const;

/** Espera da próxima tentativa depois de `autoRetries` tentativas; `null` quando acabaram (AGE-08.2). */
export function retryDelayMs(autoRetries: number): number | null {
  const minutes = RETRY_DELAYS_MIN[autoRetries];
  return minutes === undefined ? null : minutes * 60_000;
}

/** Prazo do worker em `PUBLISHING`; vencido, o dispatcher manda verificar (Regra 5.6). */
const LEASE_RENEW_MS = 60_000;
/** Regra 7b: `IN_PROGRESS` reconsulta a cada minuto, até 30 min desde o início do envio. */
export const VERIFY_RECHECK_MS = 60_000;
export const VERIFY_WINDOW_MS = 30 * 60_000;
/** Link de leitura da mídia para a rede: 1 h (AGE-NF6). */
const SIGNED_URL_TTL_S = 3_600;

interface ReservedRow {
  id: string;
  post_id: string;
  account_id: string;
  platform: SocialPlatform;
  format: PostFormat;
  caption_override: string | null;
  options: Record<string, unknown>;
  auto_retries: number;
  publish_state_enc: string | null;
  send_started_at: Date | null;
  lag_ms: number | null;
}

interface Reserved {
  id: string;
  postId: string;
  accountId: string;
  locationId: string;
  platform: SocialPlatform;
  format: PostFormat;
  captionOverride: string | null;
  options: Record<string, unknown>;
  autoRetries: number;
  stateEnc: string | null;
  attempt: number;
}

type Transition = Prisma.PostTargetUpdateManyMutationInput;

/**
 * Processamento do job `publish` (Regras 7 e 8). Roda no contexto do tenant do job (RLS). O banco
 * decide tudo: a reserva `QUEUED → PUBLISHING` com o `attempt` do job garante um envio por vez
 * (AGE-10.1), e cada transição final só vale se o destino ainda for desta tentativa.
 */
@Injectable()
export class PublishService {
  private readonly logger = new Logger(PublishService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly tokens: GrantTokensService,
    private readonly health: ConnectionHealthService,
    private readonly publishers: PublisherRegistry,
    private readonly storage: StorageAdapter,
    private readonly cipher: SecretCipher,
    private readonly audit: AuditService,
  ) {}

  async publish(job: PublishJob): Promise<void> {
    const target = await this.reserve(job);
    if (!target) {
      // Job antigo (outra tentativa) ou repetido (outro worker já reservou): nada a fazer.
      this.logger.log({
        msg: 'publish_skipped',
        locationId: job.locationId,
        targetId: job.targetId,
        attempt: job.attempt,
      });
      return;
    }

    let sendStarted = false;
    const lease = setInterval(() => {
      this.renewLease(target).catch(() => undefined);
    }, LEASE_RENEW_MS);
    lease.unref();
    try {
      let credentials;
      try {
        credentials = await this.tokens.getCredentials(target.accountId);
      } catch (error) {
        if (error instanceof AccountNotUsableError) {
          // Nada foi enviado: o destino espera a conta voltar (AGE-09.1).
          await this.hold(
            target,
            error.status === 'NEEDS_REAUTH' ? 'ACCOUNT_NEEDS_REAUTH' : 'ACCOUNT_DISCONNECTED',
          );
          return;
        }
        throw error;
      }

      const loaded = await this.load(target);
      if (!loaded) {
        await this.fail(target, 'VALIDATION_FAILED', 'VALIDATION_FAILED');
        return;
      }

      const publisher = this.publishers.get(target.platform);
      const result = await publisher.publish({
        credentials: {
          accountId: credentials.accountId,
          externalId: credentials.externalId,
          accessToken: credentials.accessToken,
        },
        target: loaded,
        state: target.stateEnc ? (JSON.parse(this.cipher.decrypt(target.stateEnc)) as PublishState) : null,
        markSendStarted: async () => {
          await this.write(target, { sendStartedAt: new Date() });
          sendStarted = true;
        },
        saveState: (state) =>
          this.write(target, { publishStateEnc: this.cipher.encrypt(JSON.stringify(state)) }),
      });
      await this.succeed(target, result);
    } catch (error) {
      await this.onError(target, error, sendStarted);
    } finally {
      clearInterval(lease);
    }
  }

  /**
   * Job `verify` (Regra 7b, AGE-10.2, AGE-10.3): o envio pode ter saído e ninguém sabe. Consulta a
   * rede antes de qualquer nova tentativa. Enquanto a rede processa (`IN_PROGRESS`), até 30 min
   * desde o início do envio, o prazo passa a vencer em 1 min: o dispatcher manda outro `verify`.
   */
  async verify(job: PublishJob, now = new Date()): Promise<void> {
    const target = await this.reserveForVerify(job);
    if (!target) return;
    if (!target.sendStartedAt) {
      // Nada foi enviado: repetir é seguro (Regra 8).
      await this.retry(target, 'LEASE_EXPIRED');
      return;
    }

    let result: VerifyResult;
    try {
      const credentials = await this.tokens.getCredentials(target.accountId);
      const loaded = await this.load(target, false);
      if (!loaded) throw new Error('post do destino não encontrado');
      result = await this.publishers.get(target.platform).verify({
        credentials: {
          accountId: credentials.accountId,
          externalId: credentials.externalId,
          accessToken: credentials.accessToken,
        },
        target: loaded,
        state: target.stateEnc ? (JSON.parse(this.cipher.decrypt(target.stateEnc)) as PublishState) : null,
        sendStartedAt: target.sendStartedAt,
      });
    } catch (error) {
      if (error instanceof ProviderAuthError) await this.markReauth(target, error);
      // Sem acesso não há como conferir: só o tempo decide (abaixo). Erro temporário reconsulta.
      result = error instanceof ProviderTemporaryError ? { status: 'IN_PROGRESS' } : { status: 'UNKNOWN' };
      this.logger.warn({
        msg: 'verify_error',
        locationId: target.locationId,
        targetId: target.id,
        attempt: target.attempt,
        error: errorKind(error),
      });
    }

    if (result.status === 'IN_PROGRESS') {
      if (now.getTime() - target.sendStartedAt.getTime() < VERIFY_WINDOW_MS) {
        await this.write(target, { leaseUntil: new Date(now.getTime() + VERIFY_RECHECK_MS) });
        return;
      }
      result = { status: 'UNKNOWN' };
    }
    if (result.status === 'PUBLISHED') await this.succeed(target, result.result);
    else if (result.status === 'NOT_PUBLISHED') await this.retry(target, 'NOT_PUBLISHED');
    else await this.fail(target, 'PUBLISH_UNCONFIRMED', 'PUBLISH_UNCONFIRMED');
    this.logger.log({
      msg: 'verify_done',
      locationId: target.locationId,
      targetId: target.id,
      attempt: target.attempt,
      result: result.status,
    });
  }

  /** Regra 7.6. */
  private async onError(target: Reserved, error: unknown, sendStarted: boolean): Promise<void> {
    if (error instanceof ProviderRejectedError) {
      const reason = error.kind === 'MEDIA' ? 'MEDIA_REJECTED' : 'CONTENT_REJECTED';
      await this.fail(target, reason, error.messageKey);
      return;
    }
    if (error instanceof ProviderAuthError || error instanceof AccountNotUsableError) {
      // AGE-08.4: a rede recusou o acesso; nada foi publicado.
      await this.hold(target, 'ACCOUNT_NEEDS_REAUTH');
      if (error instanceof ProviderAuthError) await this.markReauth(target, error);
      return;
    }
    if (sendStarted) {
      // Depois do ponto sem volta, repetir às cegas pode duplicar (AGE-10.2): só a verificação
      // decide. O prazo vence agora e o dispatcher manda verificar no próximo ciclo.
      await this.write(target, { leaseUntil: new Date() });
      this.logger.warn({
        msg: 'publish_uncertain',
        locationId: target.locationId,
        targetId: target.id,
        attempt: target.attempt,
        platform: target.platform,
        error: errorKind(error),
      });
      return;
    }
    await this.retry(target, errorKind(error));
  }

  /** AGE-08.4: a conta passa a `NEEDS_REAUTH` (Regra 6 da spec 01). */
  private async markReauth(target: Reserved, error: ProviderAuthError): Promise<void> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: target.accountId },
      select: { grantId: true },
    });
    if (account?.grantId) await this.health.markGrantNeedsReauth(account.grantId, error.reason);
  }

  /** Regra 8 (AGE-08.1, AGE-08.2). */
  private async retry(target: Reserved, kind: string): Promise<void> {
    const delay = retryDelayMs(target.autoRetries);
    if (delay === null) {
      await this.fail(target, 'PLATFORM_UNAVAILABLE', 'PLATFORM_UNAVAILABLE');
      return;
    }
    const at = new Date(Date.now() + delay);
    await this.transition(
      target,
      {
        status: 'RETRYING',
        nextAttemptAt: at,
        autoRetries: { increment: 1 },
        leaseUntil: null,
        sendStartedAt: null,
      },
      'post_target.retrying',
      { reason: kind, at: at.toISOString(), retry: target.autoRetries + 1 },
    );
  }

  private async succeed(target: Reserved, result: PublishResult): Promise<void> {
    const changed = await this.transition(
      target,
      {
        status: 'PUBLISHED',
        externalId: result.externalId,
        permalink: result.permalink,
        publishedAt: new Date(),
        publishStateEnc: null,
        leaseUntil: null,
        failureReason: null,
        failureMessage: null,
      },
      'post_target.published',
      {},
    );
    if (changed) {
      this.logger.log({
        msg: 'publish_done',
        locationId: target.locationId,
        targetId: target.id,
        attempt: target.attempt,
        platform: target.platform,
      });
    }
  }

  private async fail(target: Reserved, reason: PostFailureReason, messageKey: PostFailureMessageKey) {
    await this.transition(
      target,
      {
        status: 'FAILED',
        failureReason: reason,
        failureMessage: POST_FAILURE_MESSAGES[messageKey],
        leaseUntil: null,
      },
      'post_target.failed',
      { reason },
    );
  }

  private async hold(target: Reserved, reason: PostHoldReason) {
    await this.transition(
      target,
      { status: 'ON_HOLD', holdReason: reason, leaseUntil: null, sendStartedAt: null },
      'post_target.held',
      { reason },
    );
  }

  /**
   * Muda o status, só se o destino ainda for desta tentativa, com a auditoria de sistema na mesma
   * transação (AGE-12.2: ids, rede e formato; nada do conteúdo). Trava o post antes, na ordem do
   * gatilho de agregação.
   */
  private async transition(
    target: Reserved,
    data: Transition,
    action: AuditAction,
    extra: Record<string, unknown>,
  ): Promise<boolean> {
    return this.prisma.tenantTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM posts WHERE id = ${target.postId}::uuid FOR UPDATE`;
      const { count } = await tx.postTarget.updateMany({
        where: { id: target.id, status: 'PUBLISHING', attempt: target.attempt },
        data: { ...data, statusChangedAt: new Date() },
      });
      if (count === 0) return false;
      await this.audit.record(
        {
          action,
          entity: 'post_target',
          entityId: target.id,
          data: {
            postId: target.postId,
            accountId: target.accountId,
            platform: target.platform,
            format: target.format,
            attempt: target.attempt,
            ...extra,
          },
        },
        tx,
      );
      return true;
    });
  }

  /** Escrita sem mudar o status (envio iniciado, estado, prazo). Recusa se a tentativa perdeu o destino. */
  private async write(target: Reserved, data: Transition): Promise<void> {
    const { count } = await this.prisma.db.postTarget.updateMany({
      where: { id: target.id, status: 'PUBLISHING', attempt: target.attempt },
      data,
    });
    if (count === 0) throw new Error('destino não pertence mais a esta tentativa');
  }

  private async renewLease(target: Reserved): Promise<void> {
    await this.prisma.tenantTransaction(
      (tx) => tx.$executeRaw`
        UPDATE post_targets SET lease_until = now() + interval '5 minutes'
         WHERE id = ${target.id}::uuid AND status = 'PUBLISHING' AND attempt = ${target.attempt}`,
    );
  }

  /**
   * Regra 7.1: `QUEUED → PUBLISHING` só com o `attempt` do job. O post é travado antes (a ordem do
   * gatilho e da edição): uma edição concorrente espera ou é esperada, sem impasse.
   */
  private async reserve(job: PublishJob): Promise<Reserved | null> {
    const rows = await this.prisma.tenantTransaction(async (tx) => {
      await lockPostOf(tx, job.targetId);
      return tx.$queryRaw<ReservedRow[]>`
        UPDATE post_targets
           SET status = 'PUBLISHING', status_changed_at = now(), updated_at = now(),
               lease_until = now() + interval '5 minutes',
               started_at = coalesce(started_at, now()), send_started_at = null
         WHERE id = ${job.targetId}::uuid AND status = 'QUEUED' AND attempt = ${job.attempt}
        RETURNING id, post_id, account_id, platform::text AS platform, format::text AS format,
                  caption_override, options, auto_retries, publish_state_enc, send_started_at,
                  (extract(epoch FROM (now() - coalesce(next_attempt_at, run_at))) * 1000)::float8 AS lag_ms`;
    });
    const row = rows[0];
    if (!row) return null;
    // AGE-05.4, AGE-NF1: atraso do início em relação ao horário previsto.
    this.logger.log({
      msg: 'publish_started',
      locationId: job.locationId,
      targetId: row.id,
      attempt: job.attempt,
      platform: row.platform,
      publish_lag_ms: row.lag_ms === null ? null : Math.round(row.lag_ms),
    });
    return {
      id: row.id,
      postId: row.post_id,
      accountId: row.account_id,
      locationId: job.locationId,
      platform: row.platform,
      format: row.format,
      captionOverride: row.caption_override,
      options: row.options,
      autoRetries: row.auto_retries,
      stateEnc: row.publish_state_enc,
      attempt: job.attempt,
    };
  }

  /**
   * Regra 7b.1: a mesma tentativa, ainda `PUBLISHING`, com o prazo do worker vencido (ninguém mais
   * trabalha nela). Renova o prazo: um segundo `verify` ao mesmo tempo não acha nada.
   */
  private async reserveForVerify(
    job: PublishJob,
  ): Promise<(Reserved & { sendStartedAt: Date | null }) | null> {
    const rows = await this.prisma.tenantTransaction(async (tx) => {
      await lockPostOf(tx, job.targetId);
      return tx.$queryRaw<ReservedRow[]>`
        UPDATE post_targets
           SET lease_until = now() + interval '5 minutes', updated_at = now()
         WHERE id = ${job.targetId}::uuid AND status = 'PUBLISHING' AND attempt = ${job.attempt}
           AND lease_until < now()
        RETURNING id, post_id, account_id, platform::text AS platform, format::text AS format,
                  caption_override, options, auto_retries, publish_state_enc, send_started_at,
                  null::float8 AS lag_ms`;
    });
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      postId: row.post_id,
      accountId: row.account_id,
      locationId: job.locationId,
      platform: row.platform,
      format: row.format,
      captionOverride: row.caption_override,
      options: row.options,
      autoRetries: row.auto_retries,
      stateEnc: row.publish_state_enc,
      attempt: job.attempt,
      sendStartedAt: row.send_started_at,
    };
  }

  /**
   * Regra 7.3: relê o post e valida de novo (sem rede). `null` se não cabe mais. A verificação
   * (Regra 7b) lê sem validar: o que importa é achar o que já foi enviado.
   */
  private async load(target: Reserved, validate = true): Promise<PublishTarget | null> {
    const post = await this.prisma.db.post.findFirst({
      where: { id: target.postId, locationId: target.locationId },
      select: {
        caption: true,
        media: {
          orderBy: { position: 'asc' },
          select: {
            asset: {
              select: {
                id: true,
                kind: true,
                mime: true,
                sizeBytes: true,
                width: true,
                height: true,
                durationMs: true,
              },
            },
          },
        },
      },
    });
    if (!post) return null;
    const assets = post.media.map(({ asset }) => ({ ...asset, sizeBytes: Number(asset.sizeBytes) }));
    const caption = target.captionOverride ?? post.caption;
    const issues = validateTarget({
      platform: target.platform,
      format: target.format as Parameters<typeof validateTarget>[0]['format'],
      caption,
      media: assets,
      options: target.options,
    });
    if (validate && issues.length > 0) return null;

    const media: PublishMedia[] = assets.map((asset) => {
      const key = assetStorageKey(target.locationId, asset.id);
      return {
        assetId: asset.id,
        kind: asset.kind,
        mime: asset.mime,
        sizeBytes: asset.sizeBytes,
        width: asset.width,
        height: asset.height,
        durationMs: asset.durationMs,
        signedUrl: () => this.storage.presignGet(key, SIGNED_URL_TTL_S),
        readRange: (offset, length) => this.storage.readRange(key, offset, length),
        openRead: () => this.storage.openRead(key),
      };
    });
    return {
      id: target.id,
      postId: target.postId,
      platform: target.platform,
      format: target.format,
      caption,
      options: target.options,
      media,
    };
  }
}

/** Só o tipo do erro vai para log e auditoria: nunca a mensagem da rede. */
function errorKind(error: unknown): string {
  if (error instanceof ProviderTemporaryError) return error.kind;
  if (error instanceof Error) return error.name;
  return 'UNKNOWN';
}

/** Trava o post do destino antes de mexer nele: a ordem do gatilho e da edição, sem impasse. */
async function lockPostOf(tx: TenantTx, targetId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT p.id FROM posts p
    WHERE p.id = (SELECT post_id FROM post_targets WHERE id = ${targetId}::uuid)
    FOR UPDATE`;
}
