import type { DisconnectPreview, IntegrationStatus, SocialAccountDto } from '@crmsociais/shared';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { SocialGrant } from '../../generated/prisma/client';
import { SocialProviderRegistry } from '../../integrations/social/provider-registry';
import type { ProviderGrant } from '../../integrations/social/social-provider';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { ACCOUNT_DTO_SELECT, toAccountDto } from './account-dto';
import { AccountStatusListener } from './account-status-listener';
import { ScheduledPostsCounter } from './scheduled-posts-counter';

/** CON-08.4: a revogação não segura a desconexão por mais que isto. */
export const REVOKE_TIMEOUT_MS = 5_000;

type PlatformRevoke = 'DONE' | 'FAILED' | 'NOT_SUPPORTED' | 'NOT_LAST';

const withTimeout = <T>(promise: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('revoke_timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('revoke_failed'));
      },
    );
  });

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
  private readonly logger = new Logger(AccountsService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly cipher: SecretCipher,
    private readonly providers: SocialProviderRegistry,
    private readonly audit: AuditService,
    private readonly scheduledPosts: ScheduledPostsCounter,
    private readonly statusListener: AccountStatusListener,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** CON-08.1: quantos posts futuros ficarão retidos. Conta de outra sub-conta → 404. */
  async disconnectPreview(locationId: string, accountId: string): Promise<DisconnectPreview> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, locationId },
      select: { id: true },
    });
    if (!account) throw new NotFoundException();
    return { scheduledPostsCount: await this.scheduledPosts.countFor(locationId, accountId) };
  }

  /**
   * Regra 8 (CON-08.2–08.5): apaga os tokens e a reivindicação, mantém o registro, e apaga o grant
   * quando ele fica sem conta. A revogação na rede vem depois do commit e nunca desfaz nada.
   */
  async disconnect(locationId: string, accountId: string): Promise<SocialAccountDto> {
    const outcome = await this.prisma.tenantTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM social_accounts WHERE id = ${accountId}::uuid FOR UPDATE`;
      const account = await tx.socialAccount.findFirst({ where: { id: accountId, locationId } });
      if (!account) throw new NotFoundException();
      if (account.status === 'DISCONNECTED') return { changed: false } as const;
      await tx.socialAccount.update({
        where: { id: account.id },
        data: {
          status: 'DISCONNECTED',
          statusReason: null,
          statusChangedAt: new Date(),
          accessTokenEnc: null,
          grantId: null,
          disconnectedAt: new Date(),
        },
      });
      // CON-08.3, AGE-09.1: os posts futuros da conta ficam retidos.
      await this.statusListener.onUnusable(tx, [account.id], 'DISCONNECTED');
      // CON-03.4: a conta fica livre para outra sub-conta.
      await tx.socialAccountClaim.deleteMany({ where: { accountId: account.id } });
      let deletedGrant: SocialGrant | null = null;
      if (account.grantId) {
        // Duas contas do mesmo grant desconectadas juntas: a trava faz a segunda ver a primeira.
        await tx.$queryRaw`SELECT id FROM social_grants WHERE id = ${account.grantId}::uuid FOR UPDATE`;
        if ((await tx.socialAccount.count({ where: { grantId: account.grantId } })) === 0) {
          deletedGrant = await tx.socialGrant.delete({ where: { id: account.grantId } });
        }
      }
      return { changed: true, account, hadGrant: account.grantId !== null, deletedGrant } as const;
    });

    if (outcome.changed) {
      const { account, hadGrant, deletedGrant } = outcome;
      const platformRevoke: PlatformRevoke = deletedGrant
        ? await this.revoke(deletedGrant)
        : hadGrant
          ? 'NOT_LAST'
          : 'NOT_SUPPORTED';
      await this.audit.record({
        action: 'social_account.disconnected',
        entity: 'social_account',
        entityId: account.id,
        data: {
          platform: account.platform,
          externalId: account.externalId,
          name: account.name,
          authProvider: account.authProvider,
          actor: 'user',
          platformRevoke,
        },
      });
    }
    const row = await this.prisma.db.socialAccount.findFirstOrThrow({
      where: { id: accountId, locationId },
      select: ACCOUNT_DTO_SELECT,
    });
    return toAccountDto(row, this.env.MEDIA_PUBLIC_URL);
  }

  /** Só quando o token é exclusivo da conta (hoje, só o TikTok; ADR-017). Falha não impede (CON-08.4). */
  private async revoke(grant: SocialGrant): Promise<PlatformRevoke> {
    if (!this.providers.isConfigured(grant.authProvider)) return 'NOT_SUPPORTED';
    const adapter = this.providers.get(grant.authProvider);
    if (!adapter.revoke) return 'NOT_SUPPORTED';
    const plain: ProviderGrant = {
      externalUserId: grant.externalUserId,
      accessToken: this.cipher.decrypt(grant.accessTokenEnc),
      refreshToken: grant.refreshTokenEnc ? this.cipher.decrypt(grant.refreshTokenEnc) : null,
      accessExpiresAt: grant.accessExpiresAt,
      refreshExpiresAt: grant.refreshExpiresAt,
      reauthAt: grant.reauthAt,
      scopes: grant.scopes,
    };
    try {
      await withTimeout(adapter.revoke(plain), REVOKE_TIMEOUT_MS);
      return 'DONE';
    } catch (error) {
      this.logger.warn({
        msg: 'social_revoke_failed',
        locationId: grant.locationId,
        grantId: grant.id,
        provider: grant.authProvider,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return 'FAILED';
    }
  }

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
