import type { TenantTx } from '../../prisma/app-prisma.service';

/**
 * Quem precisa saber que uma conta mudou de status (spec 02, Regra 9). Chamado **na mesma
 * transação** que muda a conta: em `markNeedsReauth`, `disconnect` e na confirmação da
 * seleção/reconexão. A spec 02 dá a implementação (retenção dos posts da conta).
 */
export abstract class AccountStatusListener {
  /** As contas deixaram de publicar (`NEEDS_REAUTH` ou `DISCONNECTED`). */
  abstract onUnusable(
    tx: TenantTx,
    accountIds: string[],
    status: 'NEEDS_REAUTH' | 'DISCONNECTED',
  ): Promise<void>;

  /** As contas voltaram a `ACTIVE`. */
  abstract onActive(tx: TenantTx, accountIds: string[]): Promise<void>;
}
