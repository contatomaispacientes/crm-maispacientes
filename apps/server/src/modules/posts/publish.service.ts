import {
  type AuditAction,
  POST_FAILURE_MESSAGES,
  type PostFailureMessageKey,
  type PostFailureReason,
  type PostFormat,
  type PostHoldReason,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import type { Prisma } from '../../generated/prisma/client';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import {
  type PublishResult,
  type PublishState,
  ProviderRejectedError,
  type VerifyResult,
} from '../../integrations/social/publishers/social-publisher';
import { ProviderAuthError, ProviderTemporaryError } from '../../integrations/social/social-provider';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccountNotUsableError, GrantTokensService } from '../connections/grant-tokens.service';
import { CommentService } from './comment.service';
import { type ApprovalHeld, ApprovalHeldNotifier } from './approval-held-notifier';
import { type HeldRow, recordTransitions } from './holds.service';
import { PostFailedNotifier } from './post-failed-mail';
import type { PublishJob } from './publish-queue';
import {
  errorKind,
  lockPostOf,
  providerCode,
  PublishTargetLoader,
  publishCredentials,
} from './publish-target.loader';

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
    private readonly loader: PublishTargetLoader,
    private readonly publishers: PublisherRegistry,
    private readonly cipher: SecretCipher,
    private readonly audit: AuditService,
    private readonly failedMail: PostFailedNotifier,
    private readonly comments: CommentService,
    private readonly heldNotifier: ApprovalHeldNotifier,
  ) {}

  async publish(job: PublishJob): Promise<void> {
    const target = await this.reserve(job);
    if (!target) {
      // Job antigo (outra tentativa), repetido (outro worker já reservou) ou retido pela aprovação.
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

      const loaded = await this.loader.load(target);
      if (!loaded) {
        await this.fail(target, 'VALIDATION_FAILED', 'VALIDATION_FAILED');
        return;
      }

      const publisher = this.publishers.get(target.platform);
      const result = await publisher.publish({
        credentials: publishCredentials(credentials),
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
      const loaded = await this.loader.load(target, false);
      if (!loaded) throw new Error('post do destino não encontrado');
      result = await this.publishers.get(target.platform).verify({
        credentials: publishCredentials(credentials),
        target: loaded,
        state: target.stateEnc ? (JSON.parse(this.cipher.decrypt(target.stateEnc)) as PublishState) : null,
        sendStartedAt: target.sendStartedAt,
      });
    } catch (error) {
      if (error instanceof ProviderAuthError) await this.loader.markNeedsReauth(target.accountId, error);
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
      if (error instanceof ProviderAuthError) await this.loader.markNeedsReauth(target.accountId, error);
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
        providerCode: providerCode(error),
      });
      return;
    }
    await this.retry(target, errorKind(error), providerCode(error));
  }

  /** Regra 8 (AGE-08.1, AGE-08.2). */
  private async retry(target: Reserved, kind: string, code?: string): Promise<void> {
    const delay = retryDelayMs(target.autoRetries);
    if (delay === null) {
      await this.fail(target, 'PLATFORM_UNAVAILABLE', 'PLATFORM_UNAVAILABLE');
      return;
    }
    const at = new Date(Date.now() + delay);
    this.logger.warn({
      msg: 'publish_retrying',
      locationId: target.locationId,
      targetId: target.id,
      attempt: target.attempt,
      platform: target.platform,
      error: kind,
      providerCode: code,
      retry: target.autoRetries + 1,
    });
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

  /**
   * Regra 7.5. Na mesma transação, o primeiro comentário nasce `PENDING` (spec 03, Regra 4.1); o
   * envio é enfileirado depois do commit.
   */
  private async succeed(target: Reserved, result: PublishResult): Promise<void> {
    let comment = false;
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
      async (tx) => {
        comment = await this.comments.createFor(tx, target.id);
      },
    );
    if (changed && comment) await this.comments.kick(target.platform, target.id);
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
    const changed = await this.transition(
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
    // Depois do commit: o aviso nunca desfaz a transição (Regra 10, AGE-08.6).
    if (changed) await this.failedMail.notify(target.locationId, target.postId);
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
   * gatilho de agregação. `inTx` roda na mesma transação, depois da transição.
   */
  private async transition(
    target: Reserved,
    data: Transition,
    action: AuditAction,
    extra: Record<string, unknown>,
    inTx?: (tx: TenantTx) => Promise<void>,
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
      if (inTx) await inTx(tx);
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
   * gatilho e da edição): uma edição concorrente espera ou é esperada, sem impasse. O estado
   * preparado passa a ser do envio (`prepared_version = null`): o descarte (AGE-04.3) não o toca
   * mais, porque pode já ter virado um post na rede. Preparado de outra versão do post não é usado:
   * o envio faz o caminho completo (Regra 6.4).
   */
  private async reserve(job: PublishJob): Promise<Reserved | null> {
    let held: ApprovalHeld | null = null;
    const rows = await this.prisma.tenantTransaction(async (tx) => {
      await lockPostOf(tx, job.targetId);
      held = await this.holdForApproval(tx, job);
      if (held) return [];
      return tx.$queryRaw<ReservedRow[]>`
        UPDATE post_targets
           SET status = 'PUBLISHING', status_changed_at = now(), updated_at = now(),
               lease_until = now() + interval '5 minutes',
               started_at = coalesce(started_at, now()), send_started_at = null,
               prepared_version = null,
               publish_state_enc = CASE
                 WHEN prepared_version IS NOT NULL
                  AND prepared_version <> (SELECT p.version FROM posts p WHERE p.id = post_id) THEN NULL
                 ELSE publish_state_enc END
         WHERE id = ${job.targetId}::uuid AND status = 'QUEUED' AND attempt = ${job.attempt}
        RETURNING id, post_id, account_id, platform::text AS platform, format::text AS format,
                  caption_override, options, auto_retries, publish_state_enc, send_started_at,
                  (extract(epoch FROM (now() - coalesce(next_attempt_at, run_at))) * 1000)::float8 AS lag_ms`;
    });
    // Spec 09 (NOT-02.4): depois do commit; o aviso nunca desfaz a retenção.
    const retained = held as ApprovalHeld | null;
    if (retained) await this.heldNotifier.held(job.locationId, retained);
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
   * Trava da aprovação (spec 08, APR-05.1, APR-NF2): antes do ponto sem volta, na transação que
   * reserva e com o post já travado (aprovar espera ou é esperado), com aprovação exigida e o post
   * fora de `APPROVED`, o destino fica `ON_HOLD` com `APPROVAL_PENDING` e nada é enviado. A
   * aprovação o libera (APR-05.2).
   */
  private async holdForApproval(tx: TenantTx, job: PublishJob): Promise<ApprovalHeld | null> {
    // Falha fechada: sem a sub-conta visível (modo nulo), o destino também fica retido.
    const [gate] = await tx.$queryRaw<{ mode: string | null; status: string }[]>`
      SELECT l.approval_mode::text AS mode, p.approval_status::text AS status
        FROM post_targets t
        JOIN posts p ON p.id = t.post_id
        LEFT JOIN locations l ON l.id = p.location_id
       WHERE t.id = ${job.targetId}::uuid AND t.status = 'QUEUED' AND t.attempt = ${job.attempt}`;
    if (!gate || gate.mode === 'NONE' || gate.status === 'APPROVED') return null;
    const held = await tx.$queryRaw<(HeldRow & { run_at: Date | null })[]>`
      UPDATE post_targets
         SET status = 'ON_HOLD', hold_reason = 'APPROVAL_PENDING', next_attempt_at = null,
             lease_until = null, status_changed_at = now(), updated_at = now()
       WHERE id = ${job.targetId}::uuid AND status = 'QUEUED' AND attempt = ${job.attempt}
      RETURNING id, post_id, account_id, hold_reason::text AS hold_reason, run_at`;
    await recordTransitions(this.audit, tx, 'post_target.held', held);
    this.logger.log({
      msg: 'publish_held_approval',
      locationId: job.locationId,
      targetId: job.targetId,
      attempt: job.attempt,
    });
    const row = held[0];
    return row ? { postId: row.post_id, targetId: row.id, runAt: row.run_at } : null;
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
}
