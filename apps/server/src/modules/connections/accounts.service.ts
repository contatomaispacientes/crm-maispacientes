import type { IntegrationStatus, SocialAccountDto } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { ACCOUNT_DTO_SELECT, toAccountDto } from './account-dto';

const GROUP: Record<'attention' | 'active' | 'disconnected', number> = {
  attention: 0,
  active: 1,
  disconnected: 2,
};
const groupOf = (a: SocialAccountDto) =>
  a.status === 'DISCONNECTED' ? GROUP.disconnected : a.needsAttention ? GROUP.attention : GROUP.active;

/** Lista de contas e resumo das integrações da sub-conta (CON-04, CON-12). Sem cache (CON-12.2). */
@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** CON-04.1, CON-04.2, CON-04.3, CON-04.6: precisa de ação → ativas → desconectadas. */
  async list(locationId: string, now = new Date()): Promise<SocialAccountDto[]> {
    const rows = await this.prisma.db.socialAccount.findMany({
      where: { locationId },
      select: ACCOUNT_DTO_SELECT,
    });
    return rows
      .map((row) => toAccountDto(row, this.env.MEDIA_PUBLIC_URL, now))
      .sort(
        (a, b) =>
          groupOf(a) - groupOf(b) || a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id),
      );
  }

  /** CON-12.1, CON-12.2: contagem por status e contas que pedem ação, com o motivo. */
  async integrationStatus(locationId: string, now = new Date()): Promise<IntegrationStatus> {
    const accounts = await this.list(locationId, now);
    const counts: IntegrationStatus['counts'] = { ACTIVE: 0, NEEDS_REAUTH: 0, DISCONNECTED: 0 };
    const actionRequired: IntegrationStatus['actionRequired'] = [];
    for (const a of accounts) {
      counts[a.status] += 1;
      if (a.status === 'NEEDS_REAUTH') {
        actionRequired.push({
          accountId: a.id,
          platform: a.platform,
          name: a.name,
          kind: 'NEEDS_REAUTH',
          reasonLabel: a.statusReasonLabel ?? 'A rede recusou o acesso',
        });
      } else if (a.needsAttention && a.validity?.kind === 'days') {
        actionRequired.push({
          accountId: a.id,
          platform: a.platform,
          name: a.name,
          kind: 'EXPIRING',
          reasonLabel:
            a.validity.days === 0 ? 'O acesso vence hoje' : `O acesso vence em ${a.validity.days} dia(s)`,
          daysLeft: a.validity.days,
        });
      }
    }
    return { counts, actionRequired };
  }
}
