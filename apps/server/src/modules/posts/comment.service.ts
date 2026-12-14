import {
  effectiveComment,
  POST_COMMENT_MESSAGES,
  type PostCommentMessageKey,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Prisma } from '../../generated/prisma/client';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import {
  CommentRejectedError,
  type CommentTarget,
  type CommentVerifyResult,
  type PublishResult,
} from '../../integrations/social/publishers/social-publisher';
import { ProviderAuthError } from '../../integrations/social/social-provider';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccountNotUsableError, GrantTokensService } from '../connections/grant-tokens.service';
import { type CommentJob, PublishQueue } from './publish-queue';
import { errorKind, PublishTargetLoader, publishCredentials } from './publish-target.loader';

/** Prazo do worker em `SENDING` (Regra 4.2); renovado enquanto o envio durar. */
const LEASE_RENEW_MS = 60_000;
/** Regra 4.4: espera de cada nova tentativa, em minutos, a mesma sequência do AGE-08.1. */
export const COMMENT_RETRY_DELAYS_MIN = [1, 2, 5, 10, 30] as const;
/** Regra 4.5: sem resposta da rede, reconsulta a cada minuto, até 30 min desde o envio. */
export const COMMENT_VERIFY_RECHECK_MS = 60_000;
export const COMMENT_VERIFY_WINDOW_MS = 30 * 60_000;

/** Espera da próxima tentativa depois de `autoRetries`; `null` quando acabaram. */
export function commentRetryDelayMs(autoRetries: number): number | null {
  const minutes = COMMENT_RETRY_DELAYS_MIN[autoRetries];
  return minutes === undefined ? null : minutes * 60_000;
}

interface Reserved {
  targetId: string;
  locationId: string;
  platform: SocialPlatform;
  attempt: number;
  autoRetries: number;
  sendStartedAt: Date | null;
}

interface ReservedRow {
  target_id: string;
  platform: SocialPlatform;
  attempt: number;
  auto_retries: number;
  send_started_at: Date | null;
}

interface Loaded {
  accountId: string;
  comment: CommentTarget;
}

type Transition = Prisma.PostCommentUpdateManyMutationInput;

/**
 * Primeiro comentário de um destino publicado (spec 03, Regra 4; CMP-11.3, 11.4, 11.6, 11.7, NF6).
 * Ciclo próprio em `post_comments`: nada aqui muda o status do destino, que já está `PUBLISHED`.
 * Roda no contexto do tenant do job (RLS). A reserva `PENDING/RETRYING → SENDING` com o `attempt`
 * do job garante um envio por vez; depois do ponto sem volta, só a verificação decide repetir.
 * O texto do comentário nunca vai para log, auditoria nem payload de job.
 */
@Injectable()
export class CommentService {
  private readonly logger = new Logger(CommentService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly tokens: GrantTokensService,
    private readonly loader: PublishTargetLoader,
    private readonly publishers: PublisherRegistry,
    private readonly audit: AuditService,
    private readonly queue: PublishQueue,
  ) {}

  /**
   * Regra 4.1: na transação que marca o destino `PUBLISHED`. Cria o `PENDING` quando o destino é do
   * Instagram ou do Facebook e o comentário efetivo não está vazio. `true` = criou (chamar `kick`
   * depois do commit).
   */
  async createFor(tx: TenantTx, targetId: string): Promise<boolean> {
    const target = await tx.postTarget.findFirst({
      where: { id: targetId },
      select: {
        locationId: true,
        platform: true,
        firstCommentOverride: true,
        post: { select: { firstComment: true } },
      },
    });
    if (!target) return false;
    const text = effectiveComment(target.platform, target.firstCommentOverride, target.post.firstComment);
    if (!text) return false;
    const { count } = await tx.postComment.createMany({
      data: [
        {
          targetId,
          locationId: target.locationId,
          platform: target.platform,
          status: 'PENDING',
          nextAttemptAt: new Date(),
        },
      ],
      skipDuplicates: true,
    });
    return count > 0;
  }

  /**
   * Regra 4.1: depois do commit, enfileira o envio sem esperar o dispatcher. Falhar aqui (Redis fora)
   * não desfaz nada: o dispatcher acha o `PENDING` no próximo ciclo, com o mesmo `jobId`.
   */
  async kick(platform: SocialPlatform, targetId: string): Promise<void> {
    const { agencyId, locationId } = tenantContext.get();
    if (!agencyId || !locationId) throw new Error('comentário sem sub-conta no contexto');
    try {
      await this.queue.ensureComment(platform, { agencyId, locationId, targetId, attempt: 1 });
    } catch (error) {
      this.logger.warn({ msg: 'comment_kick_failed', locationId, targetId, error: errorKind(error) });
    }
  }

  /** Job `comment` (Regra 4.2 a 4.4). */
  async send(job: CommentJob): Promise<void> {
    const comment = await this.reserve(job);
    if (!comment) {
      this.logger.log({
        msg: 'comment_skipped',
        locationId: job.locationId,
        targetId: job.targetId,
        attempt: job.attempt,
      });
      return;
    }

    let sendStarted = false;
    const lease = setInterval(() => {
      this.renewLease(comment).catch(() => undefined);
    }, LEASE_RENEW_MS);
    lease.unref();
    try {
      const loaded = await this.load(comment);
      if (!loaded) {
        await this.fail(comment, 'POST_UNAVAILABLE');
        return;
      }
      const credentials = await this.tokens.getCredentials(loaded.accountId);
      const publisher = this.publishers.get(comment.platform);
      if (!publisher.publishComment) throw new Error(`rede sem comentário: ${comment.platform}`);
      const result = await publisher.publishComment({
        credentials: publishCredentials(credentials),
        comment: loaded.comment,
        markSendStarted: async () => {
          await this.write(comment, { sendStartedAt: new Date() });
          sendStarted = true;
        },
      });
      await this.succeed(comment, result);
    } catch (error) {
      await this.onError(comment, error, sendStarted);
    } finally {
      clearInterval(lease);
    }
  }

  /**
   * Job `verify-comment` (Regra 4.5): o `POST` pode ter saído e ninguém sabe. Lista os comentários
   * do post antes de qualquer nova tentativa. Sem resposta da rede, reconsulta em 1 min, até 30 min
   * desde o envio; depois, `FAILED` "confira na rede".
   */
  async verify(job: CommentJob, now = new Date()): Promise<void> {
    const comment = await this.reserveForVerify(job);
    if (!comment) return;
    if (!comment.sendStartedAt) {
      // Nada foi enviado: repetir é seguro.
      await this.retry(comment, 'LEASE_EXPIRED');
      return;
    }

    let result: CommentVerifyResult | 'NO_ANSWER' | 'UNKNOWN';
    try {
      const loaded = await this.load(comment);
      if (!loaded) {
        await this.fail(comment, 'POST_UNAVAILABLE');
        return;
      }
      const credentials = await this.tokens.getCredentials(loaded.accountId);
      const publisher = this.publishers.get(comment.platform);
      if (!publisher.verifyComment) throw new Error(`rede sem comentário: ${comment.platform}`);
      result = await publisher.verifyComment({
        credentials: publishCredentials(credentials),
        comment: loaded.comment,
        sendStartedAt: comment.sendStartedAt,
      });
    } catch (error) {
      if (error instanceof CommentRejectedError) {
        await this.fail(comment, error.messageKey);
        return;
      }
      // Sem acesso não há como conferir: a conta vai para reconexão e o resultado fica incerto.
      if (error instanceof ProviderAuthError) await this.markNeedsReauth(comment, error);
      result =
        error instanceof ProviderAuthError || error instanceof AccountNotUsableError
          ? 'UNKNOWN'
          : 'NO_ANSWER';
      this.logger.warn({
        msg: 'comment_verify_error',
        locationId: comment.locationId,
        targetId: comment.targetId,
        attempt: comment.attempt,
        error: errorKind(error),
      });
    }

    if (result === 'NO_ANSWER') {
      if (now.getTime() - comment.sendStartedAt.getTime() < COMMENT_VERIFY_WINDOW_MS) {
        await this.write(comment, { leaseUntil: new Date(now.getTime() + COMMENT_VERIFY_RECHECK_MS) });
        return;
      }
      result = 'UNKNOWN';
    }
    if (result === 'UNKNOWN') await this.fail(comment, 'UNCONFIRMED');
    else if (result.status === 'PUBLISHED') await this.succeed(comment, result.result);
    else await this.retry(comment, 'NOT_PUBLISHED');
    this.logger.log({
      msg: 'comment_verify_done',
      locationId: comment.locationId,
      targetId: comment.targetId,
      attempt: comment.attempt,
      result: typeof result === 'string' ? result : result.status,
    });
  }

  /** Regra 4.4. */
  private async onError(comment: Reserved, error: unknown, sendStarted: boolean): Promise<void> {
    if (error instanceof CommentRejectedError) {
      await this.fail(comment, error.messageKey);
      return;
    }
    if (error instanceof ProviderAuthError || error instanceof AccountNotUsableError) {
      if (error instanceof ProviderAuthError) await this.markNeedsReauth(comment, error);
      await this.fail(comment, 'NEEDS_REAUTH');
      return;
    }
    if (sendStarted) {
      // Depois do ponto sem volta, repetir às cegas pode duplicar: o prazo vence agora e o
      // dispatcher manda verificar no próximo ciclo.
      await this.write(comment, { leaseUntil: new Date() }).catch(() => undefined);
      this.logger.warn({
        msg: 'comment_uncertain',
        locationId: comment.locationId,
        targetId: comment.targetId,
        attempt: comment.attempt,
        platform: comment.platform,
        error: errorKind(error),
      });
      return;
    }
    await this.retry(comment, errorKind(error));
  }

  /** Regra 4.4: 1, 2, 5, 10 e 30 min, como o AGE-08.1; depois da 5ª, `FAILED`. */
  private async retry(comment: Reserved, kind: string): Promise<void> {
    const delay = commentRetryDelayMs(comment.autoRetries);
    if (delay === null) {
      await this.fail(comment, 'PLATFORM_UNAVAILABLE');
      return;
    }
    const at = new Date(Date.now() + delay);
    const changed = await this.transition(comment, {
      status: 'RETRYING',
      nextAttemptAt: at,
      autoRetries: { increment: 1 },
      leaseUntil: null,
      sendStartedAt: null,
    });
    if (changed) {
      this.logger.warn({
        msg: 'comment_retrying',
        locationId: comment.locationId,
        targetId: comment.targetId,
        attempt: comment.attempt,
        platform: comment.platform,
        error: kind,
        retry: comment.autoRetries + 1,
      });
    }
  }

  private async succeed(comment: Reserved, result: PublishResult): Promise<void> {
    const changed = await this.transition(
      comment,
      {
        status: 'PUBLISHED',
        externalId: result.externalId,
        permalink: result.permalink,
        leaseUntil: null,
        nextAttemptAt: null,
        failureMessage: null,
      },
      { action: 'post_comment.published', extra: {} },
    );
    if (changed) {
      this.logger.log({
        msg: 'comment_done',
        locationId: comment.locationId,
        targetId: comment.targetId,
        attempt: comment.attempt,
        platform: comment.platform,
      });
    }
  }

  private async fail(comment: Reserved, reason: PostCommentMessageKey): Promise<void> {
    const changed = await this.transition(
      comment,
      {
        status: 'FAILED',
        failureMessage: POST_COMMENT_MESSAGES[reason],
        leaseUntil: null,
        nextAttemptAt: null,
      },
      { action: 'post_comment.failed', extra: { reason } },
    );
    if (changed) {
      this.logger.warn({
        msg: 'comment_failed',
        locationId: comment.locationId,
        targetId: comment.targetId,
        attempt: comment.attempt,
        platform: comment.platform,
        reason,
      });
    }
  }

  /**
   * Muda o status só se o comentário ainda for desta tentativa, com a auditoria de sistema na mesma
   * transação (CMP-11.7: ids, rede e motivo; nunca o texto).
   */
  private async transition(
    comment: Reserved,
    data: Transition,
    audit?: { action: 'post_comment.published' | 'post_comment.failed'; extra: Record<string, unknown> },
  ): Promise<boolean> {
    return this.prisma.tenantTransaction(async (tx) => {
      const { count } = await tx.postComment.updateMany({
        where: { targetId: comment.targetId, status: 'SENDING', attempt: comment.attempt },
        data,
      });
      if (count === 0) return false;
      if (audit) {
        await this.audit.record(
          {
            action: audit.action,
            entity: 'post_comment',
            entityId: comment.targetId,
            system: true,
            data: {
              targetId: comment.targetId,
              platform: comment.platform,
              attempt: comment.attempt,
              ...audit.extra,
            },
          },
          tx,
        );
      }
      return true;
    });
  }

  /** Escrita sem mudar o status (envio iniciado, prazo). Recusa se a tentativa perdeu o comentário. */
  private async write(comment: Reserved, data: Transition): Promise<void> {
    const { count } = await this.prisma.db.postComment.updateMany({
      where: { targetId: comment.targetId, status: 'SENDING', attempt: comment.attempt },
      data,
    });
    if (count === 0) throw new Error('comentário não pertence mais a esta tentativa');
  }

  private async renewLease(comment: Reserved): Promise<void> {
    await this.prisma.tenantTransaction(
      (tx) => tx.$executeRaw`
        UPDATE post_comments SET lease_until = now() + interval '2 minutes', updated_at = now()
         WHERE target_id = ${comment.targetId}::uuid AND status = 'SENDING' AND attempt = ${comment.attempt}`,
    );
  }

  /** Conta, id do post na rede e o texto efetivo, lidos na hora do envio (o texto não é copiado). */
  private async load(comment: Reserved): Promise<Loaded | null> {
    const target = await this.prisma.db.postTarget.findFirst({
      where: { id: comment.targetId, locationId: comment.locationId, status: 'PUBLISHED' },
      select: {
        accountId: true,
        externalId: true,
        firstCommentOverride: true,
        post: { select: { firstComment: true } },
      },
    });
    if (!target?.externalId) return null;
    const text = effectiveComment(comment.platform, target.firstCommentOverride, target.post.firstComment);
    if (!text) return null;
    return {
      accountId: target.accountId,
      comment: { targetId: comment.targetId, postExternalId: target.externalId, text },
    };
  }

  private async markNeedsReauth(comment: Reserved, error: ProviderAuthError): Promise<void> {
    const target = await this.prisma.db.postTarget.findFirst({
      where: { id: comment.targetId },
      select: { accountId: true },
    });
    if (target) await this.loader.markNeedsReauth(target.accountId, error);
  }

  /**
   * Regra 4.2: `PENDING/RETRYING → SENDING` só com o `attempt` esperado pelo job e o horário vencendo
   * em até 60 s. Nenhuma linha → job antigo ou repetido.
   */
  private async reserve(job: CommentJob): Promise<Reserved | null> {
    const rows = await this.prisma.tenantTransaction(
      (tx) => tx.$queryRaw<ReservedRow[]>`
        UPDATE post_comments
           SET status = 'SENDING', attempt = attempt + 1, lease_until = now() + interval '2 minutes',
               send_started_at = null, updated_at = now()
         WHERE target_id = ${job.targetId}::uuid AND status IN ('PENDING', 'RETRYING')
           AND attempt = ${job.attempt - 1}
           AND next_attempt_at <= now() + interval '60 seconds'
        RETURNING target_id, platform::text AS platform, attempt, auto_retries, send_started_at`,
    );
    return this.reserved(job, rows[0]);
  }

  /**
   * Regra 4.5: a mesma tentativa, ainda `SENDING`, com o prazo vencido. Renova o prazo: um segundo
   * `verify-comment` ao mesmo tempo não acha nada.
   */
  private async reserveForVerify(job: CommentJob): Promise<Reserved | null> {
    const rows = await this.prisma.tenantTransaction(
      (tx) => tx.$queryRaw<ReservedRow[]>`
        UPDATE post_comments
           SET lease_until = now() + interval '2 minutes', updated_at = now()
         WHERE target_id = ${job.targetId}::uuid AND status = 'SENDING' AND attempt = ${job.attempt}
           AND lease_until < now()
        RETURNING target_id, platform::text AS platform, attempt, auto_retries, send_started_at`,
    );
    return this.reserved(job, rows[0]);
  }

  private reserved(job: CommentJob, row: ReservedRow | undefined): Reserved | null {
    if (!row) return null;
    return {
      targetId: row.target_id,
      locationId: job.locationId,
      platform: row.platform,
      attempt: row.attempt,
      autoRetries: row.auto_retries,
      sendStartedAt: row.send_started_at,
    };
  }
}
