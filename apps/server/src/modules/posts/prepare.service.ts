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
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Prisma } from '../../generated/prisma/client';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import {
  type PublishState,
  ProviderRejectedError,
} from '../../integrations/social/publishers/social-publisher';
import { ProviderAuthError } from '../../integrations/social/social-provider';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccountNotUsableError, GrantTokensService } from '../connections/grant-tokens.service';
import { PostFailedNotifier } from './post-failed-mail';
import { type DiscardJob, type PrepareJob, PublishQueue } from './publish-queue';
import {
  errorKind,
  providerCode,
  type LoadableTarget,
  lockPostOf,
  PublishTargetLoader,
  publishCredentials,
} from './publish-target.loader';

interface TargetRow {
  id: string;
  post_id: string;
  account_id: string;
  platform: SocialPlatform;
  format: PostFormat;
  caption_override: string | null;
  options: Record<string, unknown>;
}

type PreparingTarget = LoadableTarget & { version: number };

/** A preparação nunca passa do ponto sem volta: o que ela cria na rede ainda não é um post. */
const noSend = () => Promise.reject(new Error('a preparação não pode iniciar o envio'));

/**
 * Preparação antecipada (Regra 6, AGE-06) e descarte do preparado (AGE-04.3), nas filas
 * `publish-<rede>`, no contexto do tenant do job (RLS). A preparação não muda o status do destino,
 * a não ser quando ele não pode mais sair: conta sem acesso (`ON_HOLD`) ou regra que não passa
 * mais (`FAILED`, AGE-02.4). Erro temporário lança: o BullMQ tenta 3 vezes e, depois, a
 * publicação faz o caminho completo no horário (AGE-06.2).
 */
@Injectable()
export class PrepareService {
  private readonly logger = new Logger(PrepareService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly tokens: GrantTokensService,
    private readonly loader: PublishTargetLoader,
    private readonly publishers: PublisherRegistry,
    private readonly cipher: SecretCipher,
    private readonly audit: AuditService,
    private readonly queue: PublishQueue,
    private readonly failedMail: PostFailedNotifier,
  ) {}

  async prepare(job: PrepareJob): Promise<void> {
    const started = Date.now();
    const target = await this.read(job);
    if (!target) return;

    let credentials;
    try {
      credentials = await this.tokens.getCredentials(target.accountId);
    } catch (error) {
      if (error instanceof AccountNotUsableError) {
        await this.hold(
          target,
          error.status === 'NEEDS_REAUTH' ? 'ACCOUNT_NEEDS_REAUTH' : 'ACCOUNT_DISCONNECTED',
        );
        return;
      }
      throw error;
    }

    // AGE-02.4: a regra pode ter mudado desde o agendamento. Não passa → nada vai para a rede.
    const loaded = await this.loader.load(target);
    if (!loaded) {
      await this.fail(target, 'VALIDATION_FAILED', 'VALIDATION_FAILED');
      return;
    }

    const publisher = this.publishers.get(target.platform);
    let state: PublishState | null = null;
    try {
      const live = (await publisher.liveIssues?.(publishCredentials(credentials), loaded)) ?? [];
      if (live.length > 0) {
        await this.fail(target, 'VALIDATION_FAILED', 'VALIDATION_FAILED');
        return;
      }
      if (publisher.prepare) {
        let saved: PublishState | null = null;
        state =
          (await publisher.prepare({
            credentials: publishCredentials(credentials),
            target: loaded,
            state: null,
            markSendStarted: noSend,
            saveState: (next) => {
              saved = next;
              return Promise.resolve();
            },
          })) ?? saved;
      }
    } catch (error) {
      if (error instanceof ProviderRejectedError) {
        const reason = error.kind === 'MEDIA' ? 'MEDIA_REJECTED' : 'CONTENT_REJECTED';
        await this.fail(target, reason, error.messageKey);
        return;
      }
      if (error instanceof ProviderAuthError) {
        await this.hold(target, 'ACCOUNT_NEEDS_REAUTH');
        await this.loader.markNeedsReauth(target.accountId, error);
        return;
      }
      this.logger.warn({
        msg: 'prepare_error',
        locationId: job.locationId,
        targetId: job.targetId,
        version: job.version,
        error: errorKind(error),
        providerCode: providerCode(error),
      });
      throw error;
    }

    const stored = await this.store(target, job.version, state);
    this.logger.log({
      msg: stored ? 'prepare_done' : 'prepare_outdated',
      locationId: job.locationId,
      targetId: job.targetId,
      version: job.version,
      platform: target.platform,
      uploaded: state !== null,
      prepare_ms: Date.now() - started,
    });
  }

  /**
   * Job `discard-prepared` (AGE-04.3). Sem acesso à conta não há como apagar: o que ficou na rede
   * vence sozinho (container do Instagram em 24 h).
   */
  async discard(job: DiscardJob): Promise<void> {
    let credentials;
    try {
      credentials = await this.tokens.getCredentials(job.accountId);
    } catch (error) {
      if (!(error instanceof AccountNotUsableError)) throw error;
      this.logger.warn({ msg: 'discard_skipped', locationId: job.locationId, targetId: job.targetId });
      return;
    }
    const publisher = this.publishers.get(credentials.platform);
    if (!publisher.discardPrepared) return;
    const state = JSON.parse(this.cipher.decrypt(job.stateEnc)) as PublishState;
    try {
      await publisher.discardPrepared(publishCredentials(credentials), state);
    } catch (error) {
      if (error instanceof ProviderAuthError) {
        this.logger.warn({ msg: 'discard_skipped', locationId: job.locationId, targetId: job.targetId });
        return;
      }
      throw error;
    }
    this.logger.log({ msg: 'discard_done', locationId: job.locationId, targetId: job.targetId });
  }

  /**
   * Regra 6.1: só segue se o destino está `SCHEDULED` e o post na versão do job. Destino que já
   * guarda estado de um envio anterior (nova tentativa depois de `PUBLISH_UNCONFIRMED`, retenção no
   * meio do envio) não é preparado: aquele estado pode ser um post na rede e nunca pode ser tomado
   * por preparado (o descarte o apagaria). A publicação faz o caminho completo.
   */
  private async read(job: PrepareJob): Promise<PreparingTarget | null> {
    const rows = await this.prisma.db.$queryRaw<TargetRow[]>`
      SELECT t.id, t.post_id, t.account_id, t.platform::text AS platform, t.format::text AS format,
             t.caption_override, t.options
        FROM post_targets t JOIN posts p ON p.id = t.post_id
       WHERE t.id = ${job.targetId}::uuid AND t.status = 'SCHEDULED'
         AND p.version = ${job.version} AND p.deleted_at IS NULL
         AND t.publish_state_enc IS NULL`;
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
      version: job.version,
    };
  }

  /**
   * Regra 6.4: grava o preparado só se o destino segue `SCHEDULED` na mesma versão. Senão, o que
   * acabou de ir para a rede é descartado. Sem estado (rede sem upload antecipado), só marca a
   * versão: o dispatcher não prepara de novo.
   */
  private async store(target: LoadableTarget, version: number, state: PublishState | null): Promise<boolean> {
    const stateEnc = state ? this.cipher.encrypt(JSON.stringify(state)) : null;
    const count = await this.prisma.tenantTransaction(async (tx) => {
      await lockPostOf(tx, target.id);
      return tx.$executeRaw`
        UPDATE post_targets t
           SET prepared_version = ${version}, updated_at = now(), publish_state_enc = ${stateEnc}::text
          FROM posts p
         WHERE t.id = ${target.id}::uuid AND t.status = 'SCHEDULED' AND t.publish_state_enc IS NULL
           AND p.id = t.post_id AND p.version = ${version} AND p.deleted_at IS NULL`;
    });
    if (count > 0) return true;
    if (stateEnc) {
      await this.queue.enqueueDiscard(target.platform, {
        ...this.tenant(target),
        targetId: target.id,
        accountId: target.accountId,
        preparedVersion: version,
        stateEnc,
      });
    }
    return false;
  }

  private tenant(target: LoadableTarget) {
    const { agencyId } = tenantContext.get();
    if (!agencyId) throw new Error('preparação sem agência no contexto');
    return { agencyId, locationId: target.locationId };
  }

  private async fail(target: PreparingTarget, reason: PostFailureReason, messageKey: PostFailureMessageKey) {
    const changed = await this.transition(
      target,
      { status: 'FAILED', failureReason: reason, failureMessage: POST_FAILURE_MESSAGES[messageKey] },
      'post_target.failed',
      { reason, stage: 'prepare' },
    );
    // Depois do commit (Regra 10, AGE-08.6).
    if (changed) await this.failedMail.notify(target.locationId, target.postId);
    return changed;
  }

  private hold(target: PreparingTarget, reason: PostHoldReason) {
    return this.transition(target, { status: 'ON_HOLD', holdReason: reason }, 'post_target.held', {
      reason,
      stage: 'prepare',
    });
  }

  /**
   * Só sai de `SCHEDULED` e na versão que foi lida: se o dispatcher já reservou, a publicação
   * decide; se o post foi editado no meio, a próxima preparação decide. Auditoria de sistema.
   */
  private async transition(
    target: PreparingTarget,
    data: Prisma.PostTargetUpdateManyMutationInput,
    action: AuditAction,
    extra: Record<string, unknown>,
  ): Promise<boolean> {
    return this.prisma.tenantTransaction(async (tx) => {
      await lockPostOf(tx, target.id);
      const { count } = await tx.postTarget.updateMany({
        where: { id: target.id, status: 'SCHEDULED', post: { version: target.version } },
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
            ...extra,
          },
        },
        tx,
      );
      return true;
    });
  }
}
