import type { SocialNoticeKind, SocialReauthReason } from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { downloadPicture } from '../../integrations/social/picture';
import { SocialProviderRegistry } from '../../integrations/social/provider-registry';
import { type AccountSnapshot, ProviderAuthError } from '../../integrations/social/social-provider';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccountStatusListener } from './account-status-listener';
import { MailQueue } from '../users/mail-queue';
import { expiryNoticeKind } from './expiry-notice';
import { missingScopes } from './oauth-state';
import { openCandidates } from './pending-candidates';
import { accountAvatarKey } from './social-auth-queue';

interface Transitioned {
  id: string;
  platform: string;
  external_id: string;
  name: string;
  auth_provider: string;
}

/**
 * Estado das contas fora da ação do usuário: verificação diária (CON-05.5), `NEEDS_REAUTH`
 * (Regra 6), avisos uma vez só (Regra 7) e limpeza dos grants pendentes vencidos (CON-01.8).
 * Roda no contexto do tenant do job (RLS).
 */
@Injectable()
export class ConnectionHealthService {
  private readonly logger = new Logger(ConnectionHealthService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly mailQueue: MailQueue,
    private readonly providers: SocialProviderRegistry,
    private readonly cipher: SecretCipher,
    private readonly storage: StorageAdapter,
    private readonly statusListener: AccountStatusListener,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Verificação diária (CON-05.5, NF6): o token ainda vale, os escopos continuam e a conta ainda
   * aparece para o login. Atualiza nome, foto, `reauth_at` e `last_checked_at`. Acesso recusado
   * ou escopo ausente → `NEEDS_REAUTH`. Erro temporário sobe sem mudar nada (o job tenta de novo).
   * Quem chama já renovou o grant, se ele estava na janela.
   */
  async checkAccount(accountId: string, now = new Date()): Promise<void> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, status: 'ACTIVE' },
      select: {
        id: true,
        locationId: true,
        platform: true,
        externalId: true,
        accessTokenEnc: true,
        grant: true,
      },
    });
    if (!account?.grant) return;
    const { grant } = account;

    let snapshot: AccountSnapshot;
    try {
      snapshot = await this.providers.get(grant.authProvider).checkAccount({
        grant: {
          externalUserId: grant.externalUserId,
          accessToken: this.cipher.decrypt(grant.accessTokenEnc),
          refreshToken: grant.refreshTokenEnc ? this.cipher.decrypt(grant.refreshTokenEnc) : null,
          accessExpiresAt: grant.accessExpiresAt,
          refreshExpiresAt: grant.refreshExpiresAt,
          reauthAt: grant.reauthAt,
          scopes: grant.scopes,
        },
        platform: account.platform,
        externalId: account.externalId,
        accountToken: account.accessTokenEnc ? this.cipher.decrypt(account.accessTokenEnc) : null,
      });
    } catch (error) {
      if (error instanceof ProviderAuthError) {
        await this.markNeedsReauth([account.id], error.reason);
        return;
      }
      throw error;
    }

    if (missingScopes(grant.authProvider, snapshot.scopes).length > 0) {
      await this.markNeedsReauth([account.id], 'PERMISSION_REMOVED');
      return;
    }

    const avatarKey = await this.storePicture(account.locationId, account.id, snapshot.pictureUrl);
    await this.prisma.tenantTransaction(async (tx) => {
      await tx.socialGrant.updateMany({
        where: { id: grant.id },
        // Os escopos lidos alimentam `canComment` e a validação do comentário (CMP-11.5).
        data: { reauthAt: snapshot.reauthAt, scopes: snapshot.scopes },
      });
      await tx.socialAccount.updateMany({
        where: { id: account.id, status: 'ACTIVE' },
        data: {
          name: snapshot.name,
          username: snapshot.username,
          lastCheckedAt: now,
          ...(avatarKey && { avatarKey }),
        },
      });
    });
  }

  /** Regra 6, passo 4: `reauth_at` no passado → `TOKEN_EXPIRED` nas contas `ACTIVE` do grant. */
  async markExpired(grantId: string, now = new Date()): Promise<void> {
    const grant = await this.prisma.db.socialGrant.findFirst({
      where: { id: grantId, status: 'ACTIVE' },
      select: { reauthAt: true },
    });
    if (!grant?.reauthAt || grant.reauthAt > now) return;
    await this.markGrantNeedsReauth(grantId, 'TOKEN_EXPIRED');
  }

  /**
   * Aviso de validade (CON-06.2): só se a conta continua `ACTIVE` e o marco ainda é o mesmo.
   * Reconectada ou renovada no meio-tempo, não avisa.
   */
  async expiryNotice(accountId: string, kind: 'EXPIRY_7D' | 'EXPIRY_1D', now = new Date()): Promise<void> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, status: 'ACTIVE' },
      select: { grant: { select: { reauthAt: true } } },
    });
    const reauthAt = account?.grant?.reauthAt;
    if (!reauthAt || expiryNoticeKind(reauthAt, now) !== kind) return;
    await this.notify(accountId, kind);
  }

  /** CON-01.8: grant pendente vencido sai com as fotos dos candidatos. */
  async discardPendingGrant(grantId: string, now = new Date()): Promise<void> {
    const grant = await this.prisma.db.socialGrant.findFirst({
      where: { id: grantId, status: 'PENDING', pendingExpiresAt: { lt: now } },
      select: { id: true, pendingCandidatesEnc: true },
    });
    if (!grant) return;
    // Fotos primeiro: depois de vencido, a confirmação já recusa (410), e um job repetido acha o grant.
    const keys = grant.pendingCandidatesEnc
      ? openCandidates(this.cipher, grant.pendingCandidatesEnc)
          .map((c) => c.pictureKey)
          .filter((key): key is string => key !== null)
      : [];
    for (const key of keys) await this.storage.delete(key);
    await this.prisma.db.socialGrant.deleteMany({
      where: { id: grant.id, status: 'PENDING', pendingExpiresAt: { lt: now } },
    });
  }

  /** Foto nova no storage (CON-04.4). Falha = mantém a anterior. */
  private async storePicture(
    locationId: string,
    accountId: string,
    url: string | null,
  ): Promise<string | null> {
    if (!url) return null;
    const picture = await downloadPicture(url, { allowHttp: this.env.NODE_ENV === 'test' });
    if (!picture) return null;
    const key = accountAvatarKey(locationId, accountId);
    try {
      await this.storage.put(key, picture.bytes, picture.mime);
      return key;
    } catch {
      this.logger.warn({ msg: 'avatar_store_failed', locationId, accountId });
      return null;
    }
  }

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
      // Regra 9 da spec 02 (AGE-08.4, AGE-09.1): os posts da conta ficam retidos na mesma transação.
      await this.statusListener.onUnusable(
        tx,
        rows.map((r) => r.id),
        'NEEDS_REAUTH',
      );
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
