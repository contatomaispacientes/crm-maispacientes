import type { SocialPlatform } from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { PublishQueue } from './publish-queue';

interface ReservedRow {
  id: string;
  attempt: number;
  platform: SocialPlatform;
  delay_ms: number;
}

interface HeldRow {
  id: string;
  post_id: string;
  account_id: string;
  hold_reason: string;
}

interface AttemptRow {
  id: string;
  attempt: number;
  platform: SocialPlatform;
}

interface LeaseRow extends AttemptRow {
  lease_until: Date;
}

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
      // Uma linha de auditoria por conta e motivo, com a lista de ids (Regra 14).
      const groups = new Map<string, HeldRow[]>();
      for (const row of rows) {
        const key = `${row.account_id}:${row.hold_reason}`;
        groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      for (const group of groups.values()) await this.recordHeld(tx, group);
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

  private job(row: { id: string; attempt: number }) {
    const { agencyId, locationId } = tenantContext.get();
    if (!agencyId || !locationId) throw new Error('despacho sem sub-conta no contexto');
    return { agencyId, locationId, targetId: row.id, attempt: row.attempt };
  }

  /** Auditoria de sistema (AGE-12.2): ids e motivo, nada do conteúdo. */
  private async recordHeld(tx: TenantTx, rows: HeldRow[]): Promise<void> {
    const first = rows[0]!;
    await this.audit.record(
      {
        action: 'post_target.held',
        entity: 'post_target',
        entityId: rows.length === 1 ? first.id : null,
        data: {
          reason: first.hold_reason,
          targetIds: rows.map((r) => r.id),
          postIds: [...new Set(rows.map((r) => r.post_id))],
          accountIds: [...new Set(rows.map((r) => r.account_id))],
        },
      },
      tx,
    );
    this.logger.log({ msg: 'targets_held', reason: first.hold_reason, count: rows.length });
  }
}

/** Trava os posts dos destinos, em ordem de id: a mesma ordem da edição e do gatilho, sem impasse. */
async function lockPosts(tx: TenantTx, targetIds: string[]): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM posts
     WHERE id IN (SELECT post_id FROM post_targets WHERE id = ANY(${targetIds}::uuid[]))
     ORDER BY id FOR UPDATE`;
}
