import type { SocialNoticeKind, SocialReauthReason } from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { MailQueue } from '../users/mail-queue';

interface Transitioned {
  id: string;
  platform: string;
  external_id: string;
  name: string;
  auth_provider: string;
}

/**
 * Estado das contas fora da ação do usuário: `NEEDS_REAUTH` (Regra 6) e avisos uma vez só
 * (Regra 7). Roda no contexto do tenant do job; a verificação diária entra na tarefa 11.
 */
@Injectable()
export class ConnectionHealthService {
  private readonly logger = new Logger(ConnectionHealthService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly mailQueue: MailQueue,
  ) {}

  /** Todas as contas de um grant que a rede recusou (CON-05.3). */
  async markGrantNeedsReauth(grantId: string, reason: SocialReauthReason): Promise<string[]> {
    const accounts = await this.prisma.db.socialAccount.findMany({
      where: { grantId },
      select: { id: true },
    });
    return this.markNeedsReauth(
      accounts.map((a) => a.id),
      reason,
    );
  }

  /**
   * Regra 6: só quem estava `ACTIVE` muda, numa única transição mesmo com várias instâncias; a
   * auditoria vai junto. Depois avisa toda conta da lista que está `NEEDS_REAUTH`: a Regra 7 não
   * duplica, e um job repetido depois de falhar no aviso ainda avisa. Devolve as que mudaram.
   */
  async markNeedsReauth(accountIds: string[], reason: SocialReauthReason): Promise<string[]> {
    if (accountIds.length === 0) return [];
    const changed = await this.prisma.tenantTransaction(async (tx) => {
      const rows = await tx.$queryRaw<Transitioned[]>`
        UPDATE social_accounts
           SET status = 'NEEDS_REAUTH', status_reason = ${reason}::social_reauth_reason,
               status_changed_at = now(), updated_at = now()
         WHERE id = ANY(${accountIds}::uuid[]) AND status = 'ACTIVE'
        RETURNING id, platform::text, external_id, name, auth_provider::text`;
      for (const row of rows) {
        await this.audit.record(
          {
            action: 'social_account.needs_reauth',
            entity: 'social_account',
            entityId: row.id,
            data: {
              platform: row.platform,
              externalId: row.external_id,
              name: row.name,
              authProvider: row.auth_provider,
              actor: 'system',
              reason,
            },
          },
          tx,
        );
      }
      return rows.map((r) => r.id);
    });
    if (changed.length > 0) {
      this.logger.log({
        msg: 'social_needs_reauth',
        locationId: tenantContext.get().locationId,
        changed,
        reason,
      });
    }

    const toNotify = await this.prisma.db.socialAccount.findMany({
      where: { id: { in: accountIds }, status: 'NEEDS_REAUTH' },
      select: { id: true },
    });
    for (const { id } of toNotify) await this.notify(id, 'NEEDS_REAUTH');
    return changed;
  }

  /**
   * Regra 7 (CON-06.4): grava o marco e enfileira o e-mail na mesma transação. Duas instâncias
   * ao mesmo tempo: a segunda espera o índice único e não insere. Falha ao enfileirar desfaz o
   * registro, e a próxima tentativa avisa. Devolve se enfileirou.
   */
  async notify(accountId: string, kind: SocialNoticeKind): Promise<boolean> {
    const { agencyId, locationId } = tenantContext.get();
    if (!agencyId || !locationId) throw new Error('aviso de conta fora do contexto da sub-conta');
    return this.prisma.tenantTransaction(async (tx) => {
      const account = await tx.socialAccount.findFirst({
        where: { id: accountId, locationId },
        select: { noticeCycle: true },
      });
      if (!account) return false;
      const cycle = account.noticeCycle;
      const inserted = await tx.$queryRaw<{ cycle: number }[]>`
        INSERT INTO social_account_notices (account_id, location_id, kind, cycle)
        VALUES (${accountId}::uuid, ${locationId}::uuid, ${kind}::social_notice_kind, ${cycle})
        ON CONFLICT DO NOTHING
        RETURNING cycle`;
      if (inserted.length === 0) return false;
      await this.mailQueue.enqueueConnectionNotice({ agencyId, locationId, accountId, kind }, cycle);
      return true;
    });
  }
}
