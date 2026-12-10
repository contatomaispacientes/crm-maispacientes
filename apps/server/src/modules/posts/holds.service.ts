import { Injectable, Logger } from '@nestjs/common';
import type { TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccountStatusListener } from '../connections/account-status-listener';

/** Destino que mudou numa transição em lote. */
export interface HeldRow {
  id: string;
  post_id: string;
  account_id: string;
  hold_reason: string | null;
}

interface ReleasedRow extends HeldRow {
  status: string;
}

/**
 * Auditoria de sistema das transições em lote (Regra 14, AGE-12.2): uma linha por conta e motivo,
 * com a lista de ids, sem nada do conteúdo.
 */
export async function recordTransitions(
  audit: AuditService,
  tx: TenantTx,
  action: 'post_target.held' | 'post_target.released',
  rows: HeldRow[],
): Promise<void> {
  const groups = new Map<string, HeldRow[]>();
  for (const row of rows) {
    const key = `${row.account_id}:${row.hold_reason ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const group of groups.values()) {
    const first = group[0]!;
    await audit.record(
      {
        action,
        entity: 'post_target',
        entityId: group.length === 1 ? first.id : null,
        data: {
          ...(first.hold_reason && { reason: first.hold_reason }),
          targetIds: group.map((r) => r.id),
          postIds: [...new Set(group.map((r) => r.post_id))],
          accountIds: [first.account_id],
        },
        system: true,
      },
      tx,
    );
  }
}

/**
 * Regra 9 (AGE-09.1–09.3, AGE-08.4): retém os destinos de uma conta que deixou de publicar e os
 * devolve quando ela volta. Roda na transação que muda a conta (spec 01), sob RLS.
 */
@Injectable()
export class HoldsService extends AccountStatusListener {
  private readonly logger = new Logger(HoldsService.name);

  constructor(private readonly audit: AuditService) {
    super();
  }

  /** `SCHEDULED`, `QUEUED` e `RETRYING` → `ON_HOLD`. Os `PUBLISHING` terminam pelo caminho normal. */
  async onUnusable(
    tx: TenantTx,
    accountIds: string[],
    status: 'NEEDS_REAUTH' | 'DISCONNECTED',
  ): Promise<void> {
    if (accountIds.length === 0) return;
    const reason = status === 'NEEDS_REAUTH' ? 'ACCOUNT_NEEDS_REAUTH' : 'ACCOUNT_DISCONNECTED';
    await lockPostsOf(tx, accountIds, ['SCHEDULED', 'QUEUED', 'RETRYING']);
    const rows = await tx.$queryRaw<HeldRow[]>`
      UPDATE post_targets
         SET status = 'ON_HOLD', hold_reason = ${reason}::post_hold_reason, next_attempt_at = null,
             status_changed_at = now(), updated_at = now()
       WHERE account_id = ANY(${accountIds}::uuid[]) AND status IN ('SCHEDULED', 'QUEUED', 'RETRYING')
      RETURNING id, post_id, account_id, hold_reason::text AS hold_reason`;
    if (rows.length === 0) return;
    await recordTransitions(this.audit, tx, 'post_target.held', rows);
    this.logger.log({ msg: 'targets_held', reason, count: rows.length });
  }

  /**
   * Retidos pela conta: horário futuro → `SCHEDULED` (AGE-09.2); horário passado → continuam
   * `ON_HOLD` com `OVERDUE`, à espera da decisão de um MANAGER (AGE-09.3).
   */
  async onActive(tx: TenantTx, accountIds: string[]): Promise<void> {
    if (accountIds.length === 0) return;
    await lockPostsOf(tx, accountIds, ['ON_HOLD']);
    const rows = await tx.$queryRaw<ReleasedRow[]>`
      UPDATE post_targets
         SET status = (CASE WHEN run_at > now() THEN 'SCHEDULED' ELSE 'ON_HOLD' END)::post_target_status,
             hold_reason = (CASE WHEN run_at > now() THEN NULL ELSE 'OVERDUE' END)::post_hold_reason,
             auto_retries = CASE WHEN run_at > now() THEN 0 ELSE auto_retries END,
             status_changed_at = now(), updated_at = now()
       WHERE account_id = ANY(${accountIds}::uuid[]) AND status = 'ON_HOLD'
         AND hold_reason IN ('ACCOUNT_NEEDS_REAUTH', 'ACCOUNT_DISCONNECTED')
      RETURNING id, post_id, account_id, status::text AS status, hold_reason::text AS hold_reason`;
    const released = rows.filter((r) => r.status === 'SCHEDULED');
    const overdue = rows.filter((r) => r.status === 'ON_HOLD');
    if (released.length > 0) await recordTransitions(this.audit, tx, 'post_target.released', released);
    if (overdue.length > 0) await recordTransitions(this.audit, tx, 'post_target.held', overdue);
    if (rows.length > 0) {
      this.logger.log({ msg: 'targets_released', released: released.length, overdue: overdue.length });
    }
  }
}

/** Trava os posts dos destinos, em ordem de id: a mesma ordem da edição, do despacho e do gatilho. */
async function lockPostsOf(tx: TenantTx, accountIds: string[], statuses: string[]): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM posts
     WHERE id IN (SELECT post_id FROM post_targets
                   WHERE account_id = ANY(${accountIds}::uuid[])
                     AND status::text = ANY(${statuses}::text[]))
     ORDER BY id FOR UPDATE`;
}
