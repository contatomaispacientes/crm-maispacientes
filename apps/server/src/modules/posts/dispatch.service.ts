import type { SocialPlatform } from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { type HeldRow, recordTransitions } from './holds.service';
import { type DiscardJob, PublishQueue } from './publish-queue';

interface ReservedRow {
  id: string;
  attempt: number;
  platform: SocialPlatform;
  delay_ms: number;
}

interface AttemptRow {
  id: string;
  attempt: number;
  platform: SocialPlatform;
}

interface LeaseRow extends AttemptRow {
  lease_until: Date;
}

interface CommentDueRow {
  target_id: string;
  attempt: number;
  platform: SocialPlatform;
  delay_ms: number;
}

interface CommentLeaseRow {
  target_id: string;
  attempt: number;
  platform: SocialPlatform;
  lease_until: Date;
}

interface PrepareRow {
  id: string;
  platform: SocialPlatform;
  version: number;
}

/** Preparado tirado de um destino (Regras 1.8 e 4), a descartar depois do commit. */
export interface PreparedToDiscard {
  platform: SocialPlatform;
  job: DiscardJob;
}

/** Estados em que o preparado ainda não foi usado por um envio (a reserva o tira). */
const NOT_IN_FLIGHT = ['DRAFT', 'SCHEDULED', 'ON_HOLD', 'FAILED', 'CANCELED'] as const;

/**
 * Passos do despacho (Regra 5) que gravam, no contexto da sub-conta (cliente do app, RLS). Quem
 * chama já escolheu os ids: o dispatcher do scheduler (leitura de sistema) ou o `kick` da api.
 * Toda escrita é condicional: o `WHERE` reavalia o estado, então ids velhos não fazem mal.
 */
@Injectable()
export class DispatchService {
  private readonly logger = new Logger(DispatchService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly queue: PublishQueue,
    private readonly audit: AuditService,
  ) {}

  /**
   * Regra 5.2 e 5.3: reserva `SCHEDULED`/`RETRYING` que vencem em até 60 s (de conta `ACTIVE`,
   * vencidos há no máximo 30 min) e enfileira cada um com o atraso até o horário. `attempt + 1` é
   * a chave do job (AGE-10.1). Os posts são travados antes, na ordem do gatilho e da edição: uma
   * edição em curso segura a reserva, que depois reavalia o horário (horário velho não sai).
   */
  async reserve(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    const rows = await this.prisma.tenantTransaction(async (tx) => {
      await lockPosts(tx, targetIds);
      return tx.$queryRaw<ReservedRow[]>`
        UPDATE post_targets t
           SET status = 'QUEUED', attempt = t.attempt + 1, queued_at = now(),
               status_changed_at = now(), updated_at = now(),
               next_attempt_at = CASE WHEN t.status = 'RETRYING' THEN t.next_attempt_at END
          FROM social_accounts a
         WHERE t.id = ANY(${targetIds}::uuid[]) AND a.id = t.account_id AND a.status = 'ACTIVE'
           AND ((t.status = 'SCHEDULED' AND t.run_at <= now() + interval '60 seconds'
                 AND t.run_at >= now() - interval '30 minutes')
             OR (t.status = 'RETRYING' AND t.next_attempt_at <= now() + interval '60 seconds'))
        RETURNING t.id, t.attempt, t.platform::text AS platform,
                  greatest(0, extract(epoch FROM (coalesce(t.next_attempt_at, t.run_at) - now())) * 1000)::float8
                    AS delay_ms`;
    });
    // Uma falha aqui deixa o destino `QUEUED` sem job: a recuperação (Regra 5.6) reenfileira.
    for (const row of rows) {
      await this.queue.enqueuePublish(row.platform, this.job(row), row.delay_ms);
    }
    return rows.length;
  }

  /**
   * Regra 5.4 (AGE-09.1): retenção de segurança. Destino ainda não enviado de conta que não está
   * `ACTIVE` vai a `ON_HOLD` com o motivo da conta. Os `PUBLISHING` terminam pelo caminho normal.
   */
  async holdUnusable(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    return this.prisma.tenantTransaction(async (tx) => {
      await lockPosts(tx, targetIds);
      const rows = await tx.$queryRaw<HeldRow[]>`
        UPDATE post_targets t
           SET status = 'ON_HOLD', status_changed_at = now(), updated_at = now(), next_attempt_at = null,
               hold_reason = (CASE a.status WHEN 'NEEDS_REAUTH' THEN 'ACCOUNT_NEEDS_REAUTH'
                                            ELSE 'ACCOUNT_DISCONNECTED' END)::post_hold_reason
          FROM social_accounts a
         WHERE t.id = ANY(${targetIds}::uuid[]) AND a.id = t.account_id AND a.status <> 'ACTIVE'
           AND t.status IN ('SCHEDULED', 'RETRYING', 'QUEUED')
        RETURNING t.id, t.post_id, t.account_id, t.hold_reason::text AS hold_reason`;
      if (rows.length > 0) await this.recordHeld(tx, rows);
      return rows.length;
    });
  }

  /** Regra 5.5 (AGE-05.3): `SCHEDULED` vencido há mais de 30 min espera a decisão de um MANAGER. */
  async holdOverdue(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    return this.prisma.tenantTransaction(async (tx) => {
      await lockPosts(tx, targetIds);
      const rows = await tx.$queryRaw<HeldRow[]>`
        UPDATE post_targets
           SET status = 'ON_HOLD', hold_reason = 'OVERDUE', status_changed_at = now(), updated_at = now()
         WHERE id = ANY(${targetIds}::uuid[]) AND status = 'SCHEDULED'
           AND run_at < now() - interval '30 minutes'
        RETURNING id, post_id, account_id, hold_reason::text AS hold_reason`;
      if (rows.length > 0) await this.recordHeld(tx, rows);
      return rows.length;
    });
  }

  /**
   * Regra 5.6: `QUEUED` há mais de 2 min e vencido há mais de 60 s perdeu o job (Redis reiniciado,
   * scheduler caiu entre reservar e enfileirar). Volta com o mesmo `jobId`: nada sai duas vezes.
   */
  async recoverQueued(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    const rows = await this.prisma.db.$queryRaw<AttemptRow[]>`
      SELECT id, attempt, platform::text AS platform FROM post_targets
       WHERE id = ANY(${targetIds}::uuid[]) AND status = 'QUEUED'
         AND queued_at < now() - interval '2 minutes'
         AND coalesce(next_attempt_at, run_at) < now() - interval '60 seconds'`;
    for (const row of rows) await this.queue.ensurePublish(row.platform, this.job(row));
    return rows.length;
  }

  /** Regra 5.6: `PUBLISHING` com o prazo do worker vencido → verificação antes de repetir (Regra 7b). */
  async verifyExpired(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    const rows = await this.prisma.db.$queryRaw<LeaseRow[]>`
      SELECT id, attempt, platform::text AS platform, lease_until FROM post_targets
       WHERE id = ANY(${targetIds}::uuid[]) AND status = 'PUBLISHING' AND lease_until < now()`;
    for (const row of rows) await this.queue.enqueueVerify(row.platform, this.job(row), row.lease_until);
    return rows.length;
  }

  /**
   * Spec 03, Regra 4.6: primeiro comentário `PENDING`/`RETRYING` que vence em até 60 s ganha o job
   * `comment` com o `attempt` que a reserva espera e o atraso até o horário. O `jobId` é o mesmo do
   * `kick`: ciclos seguidos e o job ainda na fila viram um só, e o perdido (Redis limpo) volta.
   */
  async comments(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    const rows = await this.prisma.db.$queryRaw<CommentDueRow[]>`
      SELECT target_id, attempt, platform::text AS platform,
             greatest(0, extract(epoch FROM (next_attempt_at - now())) * 1000)::float8 AS delay_ms
        FROM post_comments
       WHERE target_id = ANY(${targetIds}::uuid[]) AND status IN ('PENDING', 'RETRYING')
         AND next_attempt_at <= now() + interval '60 seconds'`;
    for (const row of rows) {
      await this.queue.ensureComment(
        row.platform,
        { ...this.tenant(), targetId: row.target_id, attempt: row.attempt + 1 },
        row.delay_ms,
      );
    }
    return rows.length;
  }

  /** Spec 03, Regra 4.5 e 4.6: comentário `SENDING` com o prazo vencido → `verify-comment`. */
  async verifyComments(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    const rows = await this.prisma.db.$queryRaw<CommentLeaseRow[]>`
      SELECT target_id, attempt, platform::text AS platform, lease_until FROM post_comments
       WHERE target_id = ANY(${targetIds}::uuid[]) AND status = 'SENDING' AND lease_until < now()`;
    for (const row of rows) {
      await this.queue.enqueueVerifyComment(
        row.platform,
        { ...this.tenant(), targetId: row.target_id, attempt: row.attempt },
        row.lease_until,
      );
    }
    return rows.length;
  }

  /**
   * Regra 5.7 e 2.6 (AGE-06.1, AGE-06.3): `SCHEDULED` que vence em até 10 min e ainda não foi
   * preparado na versão atual do post ganha um job `prepare` (um por versão).
   */
  async prepare(targetIds: string[]): Promise<number> {
    if (targetIds.length === 0) return 0;
    const rows = await this.prisma.db.$queryRaw<PrepareRow[]>`
      SELECT t.id, t.platform::text AS platform, p.version
        FROM post_targets t JOIN posts p ON p.id = t.post_id
       WHERE t.id = ANY(${targetIds}::uuid[]) AND t.status = 'SCHEDULED' AND p.deleted_at IS NULL
         AND t.run_at <= now() + interval '10 minutes' AND t.run_at >= now() - interval '30 minutes'
         AND t.prepared_version IS DISTINCT FROM p.version`;
    const { agencyId, locationId } = this.tenant();
    for (const row of rows) {
      await this.queue.enqueuePrepare(row.platform, {
        agencyId,
        locationId,
        targetId: row.id,
        version: row.version,
      });
    }
    return rows.length;
  }

  /**
   * Regras 1.8 e 4 (AGE-04.3): na transação de quem edita, cancela ou apaga, tira o preparado dos
   * destinos (que ainda não saíram) e devolve o que descartar na rede depois do commit.
   */
  async takePrepared(tx: TenantTx, postId: string, targetIds?: string[]): Promise<PreparedToDiscard[]> {
    const where = {
      postId,
      preparedVersion: { not: null },
      status: { in: [...NOT_IN_FLIGHT] },
      ...(targetIds && { id: { in: targetIds } }),
    };
    const rows = await tx.postTarget.findMany({
      where,
      select: { id: true, accountId: true, platform: true, preparedVersion: true, publishStateEnc: true },
    });
    if (rows.length === 0) return [];
    await tx.postTarget.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { preparedVersion: null, publishStateEnc: null },
    });
    const { agencyId, locationId } = this.tenant();
    return rows
      .filter((r) => r.publishStateEnc !== null)
      .map((r) => ({
        platform: r.platform,
        job: {
          agencyId,
          locationId,
          targetId: r.id,
          accountId: r.accountId,
          preparedVersion: r.preparedVersion!,
          stateEnc: r.publishStateEnc!,
        },
      }));
  }

  /** Depois do commit. Falhar aqui só deixa o preparado vencer sozinho na rede: não desfaz a ação. */
  async discard(items: PreparedToDiscard[]): Promise<void> {
    for (const { platform, job } of items) {
      try {
        await this.queue.enqueueDiscard(platform, job);
      } catch (error) {
        this.logger.warn({
          msg: 'discard_enqueue_failed',
          locationId: job.locationId,
          targetId: job.targetId,
          error: error instanceof Error ? error.name : 'UNKNOWN',
        });
      }
    }
  }

  private tenant() {
    const { agencyId, locationId } = tenantContext.get();
    if (!agencyId || !locationId) throw new Error('despacho sem sub-conta no contexto');
    return { agencyId, locationId };
  }

  private job(row: { id: string; attempt: number }) {
    return { ...this.tenant(), targetId: row.id, attempt: row.attempt };
  }

  /** Auditoria de sistema (AGE-12.2): uma linha por conta e motivo, nada do conteúdo. */
  private async recordHeld(tx: TenantTx, rows: HeldRow[]): Promise<void> {
    await recordTransitions(this.audit, tx, 'post_target.held', rows);
    this.logger.log({ msg: 'targets_held', reason: rows[0]!.hold_reason, count: rows.length });
  }
}

/** Trava os posts dos destinos, em ordem de id: a mesma ordem da edição e do gatilho, sem impasse. */
async function lockPosts(tx: TenantTx, targetIds: string[]): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM posts
     WHERE id IN (SELECT post_id FROM post_targets WHERE id = ANY(${targetIds}::uuid[]))
     ORDER BY id FOR UPDATE`;
}
