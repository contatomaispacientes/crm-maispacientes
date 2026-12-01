import type { User } from '../../generated/prisma/client';
import type { TenantTx } from '../../prisma/app-prisma.service';
import type { AuditService } from '../audit/audit.service';

/**
 * FND-03.6, a mesma operação pela API e pela CLI: apaga o segredo (inclusive um pendente),
 * derruba as sessões e registra a origem. Quem exige as 2 etapas reconfigura no próximo login.
 * A agência precisa estar no contexto antes de a transação abrir.
 */
export async function resetTotp(
  tx: TenantTx,
  audit: AuditService,
  target: Pick<User, 'id'>,
  source: 'api' | 'cli',
): Promise<void> {
  await tx.user.update({
    where: { id: target.id },
    data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null },
  });
  await endSessions(tx, target.id);
  await audit.record(
    { action: 'auth.totp_reset', entity: 'user', entityId: target.id, data: { source } },
    tx,
  );
}

/**
 * Derruba as sessões de outra pessoa (FND-02.8). Apaga em vez de marcar como revogado: um token
 * marcado, ao ser renovado pelo dono, contaria como reuso e geraria um alarme falso (FND-02.4).
 */
export async function endSessions(tx: TenantTx, userId: string): Promise<void> {
  await tx.refreshToken.deleteMany({ where: { userId } });
}
