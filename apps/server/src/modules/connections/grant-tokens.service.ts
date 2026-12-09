import { randomUUID } from 'node:crypto';
import type { SocialAccountStatus, SocialAuthProvider, SocialPlatform } from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { SecretCipher } from '../../common/security/secret-cipher';
import type { SocialGrant } from '../../generated/prisma/client';
import { REDIS, whenRedisReady } from '../../infra/redis/redis.module';
import { SocialProviderRegistry } from '../../integrations/social/provider-registry';
import {
  ProviderAuthError,
  type ProviderGrant,
  ProviderTemporaryError,
} from '../../integrations/social/social-provider';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { ConnectionHealthService } from './health.service';

/**
 * Antecedência da renovação por provedor (Regra 5, CON-05.1, CON-NF5). Sem entrada: a rede não
 * renova sem a pessoa (Meta), e o aviso de validade cuida do resto.
 */
export const REFRESH_WINDOW_MS: Partial<Record<SocialAuthProvider, number>> = {
  TIKTOK: 60 * 60_000,
  GOOGLE: 5 * 60_000,
};

/** O acesso do grant precisa ser renovado agora? */
export function refreshDue(provider: SocialAuthProvider, accessExpiresAt: Date | null, now: Date): boolean {
  const window = REFRESH_WINDOW_MS[provider];
  if (window === undefined || accessExpiresAt === null) return false;
  return accessExpiresAt.getTime() - now.getTime() <= window;
}

export const REFRESH_LOCK_TTL_MS = 60_000;
/** Sem a trava, quanto se espera o outro processo terminar antes de reler o grant. */
export const REFRESH_WAIT_MS = 10_000;
const REFRESH_POLL_MS = 100;
export const REFRESH_TIMEOUT_MS = 15_000;
const REDIS_READY_TIMEOUT_MS = 5_000;

const lockKey = (grantId: string) => `social:grant-refresh:${grantId}`;
/** Solta a trava só se ainda for de quem a pegou (ela pode ter vencido e passado a outro). */
const RELEASE_LOCK = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/** CON-05.4: a conta não pode ser usada para publicar nem coletar métricas. */
export class AccountNotUsableError extends Error {
  constructor(
    public readonly accountId: string,
    public readonly status: SocialAccountStatus | 'NOT_FOUND',
  ) {
    super(`Conta social não utilizável: ${status}`);
    this.name = 'AccountNotUsableError';
  }
}

/** Token pronto para uma chamada à rede. Só existe na memória de quem chama (CON-11.5). */
export interface AccountCredentials {
  accountId: string;
  platform: SocialPlatform;
  provider: SocialAuthProvider;
  externalId: string;
  accessToken: string;
}

const withTimeout = <T>(promise: Promise<T>, ms: number, onTimeout: () => Error) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Única porta para os tokens das contas (Regra 5): as specs 02 e 04 chamam `getCredentials`.
 * Roda no contexto do tenant (RLS); o token em claro não sai daqui para log nem payload.
 */
@Injectable()
export class GrantTokensService {
  private readonly logger = new Logger(GrantTokensService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly cipher: SecretCipher,
    private readonly providers: SocialProviderRegistry,
    private readonly health: ConnectionHealthService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Token da conta (Página) ou do grant, renovado antes se estiver na janela. Conta que não está
   * `ACTIVE` → `AccountNotUsableError` (CON-05.4). Rede fora durante a renovação: se o acesso
   * atual ainda vale, segue com ele; senão `ProviderTemporaryError` (CON-05.2).
   */
  async getCredentials(accountId: string, now = new Date()): Promise<AccountCredentials> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId },
      select: {
        id: true,
        status: true,
        platform: true,
        externalId: true,
        accessTokenEnc: true,
        grantId: true,
      },
    });
    if (!account) throw new AccountNotUsableError(accountId, 'NOT_FOUND');
    if (account.status !== 'ACTIVE' || !account.grantId) {
      throw new AccountNotUsableError(accountId, account.status);
    }
    let grant = await this.prisma.db.socialGrant.findFirst({ where: { id: account.grantId } });
    if (!grant) throw new AccountNotUsableError(accountId, 'NOT_FOUND');

    if (refreshDue(grant.authProvider, grant.accessExpiresAt, now)) {
      const before: SocialGrant = grant;
      try {
        grant = await this.refreshGrant(before.id, now);
      } catch (error) {
        const stillValid = before.accessExpiresAt !== null && before.accessExpiresAt > now;
        if (!(error instanceof ProviderTemporaryError) || !stillValid) throw error;
        grant = before;
      }
      if (!grant) throw new AccountNotUsableError(accountId, 'NOT_FOUND');
      // A renovação pode ter levado a conta a NEEDS_REAUTH (erro de autorização).
      const current = await this.prisma.db.socialAccount.findFirst({
        where: { id: accountId },
        select: { status: true },
      });
      if (current?.status !== 'ACTIVE') {
        throw new AccountNotUsableError(accountId, current?.status ?? 'NOT_FOUND');
      }
    }

    return {
      accountId: account.id,
      platform: account.platform,
      provider: grant.authProvider,
      externalId: account.externalId,
      accessToken: this.cipher.decrypt(account.accessTokenEnc ?? grant.accessTokenEnc),
    };
  }

  /**
   * Renova o acesso do grant com a trava `social:grant-refresh:{grantId}` (Regra 5). Sem a trava,
   * espera o outro processo e relê. Devolve o grant atual (`null` se ele sumiu).
   * - `ProviderTemporaryError`: nada muda, quem chamou tenta de novo (CON-05.2);
   * - `ProviderAuthError`: as contas do grant vão a `NEEDS_REAUTH` (Regra 6) e lança
   *   `AccountNotUsableError`.
   */
  async refreshGrant(grantId: string, now = new Date()): Promise<SocialGrant | null> {
    await withTimeout(
      whenRedisReady(this.redis),
      REDIS_READY_TIMEOUT_MS,
      () => new Error('Redis indisponível'),
    );
    const owner = randomUUID();
    const locked = await this.redis.set(lockKey(grantId), owner, 'PX', REFRESH_LOCK_TTL_MS, 'NX');
    if (locked !== 'OK') return this.waitForOtherRefresh(grantId);

    try {
      const grant = await this.prisma.db.socialGrant.findFirst({ where: { id: grantId, status: 'ACTIVE' } });
      // Outro processo já renovou entre a leitura de quem chamou e a trava.
      if (!grant || !refreshDue(grant.authProvider, grant.accessExpiresAt, now)) return grant;
      const adapter = this.providers.get(grant.authProvider);
      if (!adapter.refresh) return grant;

      let fresh: ProviderGrant;
      try {
        fresh = await withTimeout(
          adapter.refresh(this.plain(grant)),
          REFRESH_TIMEOUT_MS,
          () => new ProviderTemporaryError('TIMEOUT'),
        );
      } catch (error) {
        if (error instanceof ProviderAuthError) {
          await this.health.markGrantNeedsReauth(grant.id, error.reason);
          throw new AccountNotUsableError(grant.id, 'NEEDS_REAUTH');
        }
        this.logger.warn({
          msg: 'social_refresh_failed',
          grantId: grant.id,
          locationId: grant.locationId,
          provider: grant.authProvider,
          error: error instanceof ProviderTemporaryError ? error.kind : 'unknown',
        });
        throw error instanceof ProviderTemporaryError ? error : new ProviderTemporaryError('BAD_RESPONSE');
      }

      // Todos os valores devolvidos: o refresh do TikTok pode mudar a cada renovação.
      return await this.prisma.tenantTransaction((tx) =>
        tx.socialGrant.update({
          where: { id: grant.id },
          data: {
            accessTokenEnc: this.cipher.encrypt(fresh.accessToken),
            refreshTokenEnc: fresh.refreshToken
              ? this.cipher.encrypt(fresh.refreshToken)
              : grant.refreshTokenEnc,
            accessExpiresAt: fresh.accessExpiresAt,
            refreshExpiresAt: fresh.refreshExpiresAt ?? grant.refreshExpiresAt,
            reauthAt: fresh.reauthAt,
            scopes: fresh.scopes.length > 0 ? fresh.scopes : grant.scopes,
          },
        }),
      );
    } finally {
      await this.redis.eval(RELEASE_LOCK, 1, lockKey(grantId), owner).catch(() => undefined);
    }
  }

  private async waitForOtherRefresh(grantId: string): Promise<SocialGrant | null> {
    const deadline = Date.now() + REFRESH_WAIT_MS;
    while (Date.now() < deadline && (await this.redis.exists(lockKey(grantId))) === 1) {
      await sleep(REFRESH_POLL_MS);
    }
    return this.prisma.db.socialGrant.findFirst({ where: { id: grantId } });
  }

  private plain(grant: SocialGrant): ProviderGrant {
    return {
      externalUserId: grant.externalUserId,
      accessToken: this.cipher.decrypt(grant.accessTokenEnc),
      refreshToken: grant.refreshTokenEnc ? this.cipher.decrypt(grant.refreshTokenEnc) : null,
      accessExpiresAt: grant.accessExpiresAt,
      refreshExpiresAt: grant.refreshExpiresAt,
      reauthAt: grant.reauthAt,
      scopes: grant.scopes,
    };
  }
}
