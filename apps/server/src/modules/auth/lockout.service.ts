import { Inject, Injectable } from '@nestjs/common';
import { hmacHex } from '../../common/security/hmac';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { accountLocked } from './auth.errors';

export const MAX_FAILURES = 10;
export const FAILURE_WINDOW_MINUTES = 15;
export const LOCK_MINUTES = 15;

/**
 * Bloqueio por tentativas (FND-02.5), exista a conta ou não. Fica no banco, então sobrevive a
 * reinício da api (FND-NF5). A chave é o HMAC do e-mail: a tabela não guarda o que foi digitado.
 */
@Injectable()
export class LockoutService {
  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async assertNotLocked(email: string, tx?: TenantTx): Promise<void> {
    const row = await this.within(tx, (db) =>
      db.authLockout.findUnique({ where: { emailHash: this.key(email) }, select: { lockedUntil: true } }),
    );
    const msLeft = row?.lockedUntil ? row.lockedUntil.getTime() - Date.now() : 0;
    if (msLeft > 0) throw accountLocked(Math.ceil(msLeft / 60_000));
  }

  /** Conta uma falha na janela atual; na 10ª bloqueia por 15 min. A contagem é atômica. */
  async registerFailure(email: string, tx?: TenantTx): Promise<void> {
    const emailHash = this.key(email);
    await this.within(tx, async (db) => {
      const [row] = await db.$queryRaw<Array<{ failed_count: number }>>`
        INSERT INTO auth_lockouts (email_hash, failed_count, window_started_at, updated_at)
        VALUES (${emailHash}, 1, now(), now())
        ON CONFLICT (email_hash) DO UPDATE SET
          failed_count = CASE
            WHEN auth_lockouts.window_started_at <= now() - make_interval(mins => ${FAILURE_WINDOW_MINUTES}::int)
            THEN 1 ELSE auth_lockouts.failed_count + 1 END,
          window_started_at = CASE
            WHEN auth_lockouts.window_started_at <= now() - make_interval(mins => ${FAILURE_WINDOW_MINUTES}::int)
            THEN now() ELSE auth_lockouts.window_started_at END,
          updated_at = now()
        RETURNING failed_count`;
      if ((row?.failed_count ?? 0) < MAX_FAILURES) return;
      await db.authLockout.update({
        where: { emailHash },
        data: {
          failedCount: 0,
          windowStartedAt: new Date(),
          lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000),
        },
      });
    });
  }

  async reset(email: string, tx?: TenantTx): Promise<void> {
    await this.within(tx, (db) => db.authLockout.deleteMany({ where: { emailHash: this.key(email) } }));
  }

  /** Usa a transação de quem chama; sem ela, abre uma. */
  private within<T>(tx: TenantTx | undefined, work: (db: TenantTx) => Promise<T>): Promise<T> {
    return tx ? work(tx) : this.prisma.tenantTransaction(work);
  }

  /** O prefixo separa este HMAC dos outros usos da mesma chave. */
  private key(email: string): string {
    return hmacHex(`lockout:${email.trim().toLowerCase()}`, this.env.HASH_SECRET);
  }
}
