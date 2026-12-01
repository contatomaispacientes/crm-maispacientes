import type { TotpLoginInput, TotpSetupResponse } from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { toDataURL } from 'qrcode';
import { unauthorized } from '../../common/auth/auth.errors';
import { SecretCipher } from '../../common/security/secret-cipher';
import type { User } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import {
  totpAlreadyEnabled,
  totpInvalid,
  totpNotEnabled,
  totpRequiredForRole,
  totpSetupMissing,
} from './auth.errors';
import { LockoutService } from './lockout.service';
import { requiresTotp } from './role-rules';
import { TotpChallengeService } from './totp-challenge.service';
import { newTotpSecret, otpauthUrl, verifyTotp } from './totp';

/** Verificação em duas etapas por app autenticador (FND-03). */
@Injectable()
export class TotpService {
  private readonly logger = new Logger(TotpService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly cipher: SecretCipher,
    private readonly lockout: LockoutService,
    private readonly challenges: TotpChallengeService,
  ) {}

  /** Segredo novo, ainda pendente: refazer troca o pendente. Só passa a valer no `confirm`. */
  async setup(userId: string): Promise<TotpSetupResponse> {
    const user = await this.prisma.db.user.findUnique({ where: { id: userId } });
    if (!user?.active) throw unauthorized();
    const secret = newTotpSecret();
    // A condição vai no UPDATE: nunca troca o segredo de quem já ativou, nem em corrida com o confirm.
    const { count } = await this.prisma.db.user.updateMany({
      where: { id: userId, totpEnabledAt: null },
      data: { totpSecret: this.cipher.encrypt(secret), totpLastStep: null },
    });
    if (count !== 1) throw totpAlreadyEnabled();
    const url = otpauthUrl(secret, user.email);
    return { secret, otpauthUrl: url, qrDataUrl: await toDataURL(url, { margin: 1, width: 240 }) };
  }

  /** Ativa com o primeiro código do segredo pendente (FND-03.1). */
  async confirm(userId: string, code: string): Promise<User> {
    const user = await this.withUserLock(userId, async (tx, current) => {
      if (current.totpEnabledAt) throw totpAlreadyEnabled();
      if (!current.totpSecret) throw totpSetupMissing();
      const step = await this.checkCode(tx, current, code);
      if (step === null) return null;
      return tx.user.update({
        where: { id: userId },
        data: { totpEnabledAt: new Date(), totpLastStep: step },
      });
    });
    // A linha em audit_logs entra com o AuditService (tarefa 10).
    this.logger.log({ msg: 'auth.totp_enabled', userId });
    return user;
  }

  /** Só MEMBER desativa, e com um código válido (FND-03.1, FND-03.3). */
  async disable(userId: string, code: string): Promise<void> {
    await this.withUserLock(userId, async (tx, current) => {
      // Papel lido do banco: o do access token pode ter até 15 min.
      if (requiresTotp(current.agencyRole)) throw totpRequiredForRole();
      if (!current.totpEnabledAt) throw totpNotEnabled();
      if ((await this.checkCode(tx, current, code)) === null) return null;
      return tx.user.update({
        where: { id: userId },
        data: { totpSecret: null, totpEnabledAt: null, totpLastStep: null },
      });
    });
    this.logger.log({ msg: 'auth.totp_disabled', userId });
  }

  /** Segunda etapa do login (FND-03.2). Devolve o usuário para o AuthService abrir a sessão. */
  async completeLogin({ challengeToken, code }: TotpLoginInput): Promise<User> {
    const { userId, jti } = await this.challenges.read(challengeToken);
    const user = await this.withUserLock(userId, async (tx, current) => {
      if (!current.totpEnabledAt) throw unauthorized();
      const step = await this.checkCode(tx, current, code);
      if (step === null) return null;
      await this.lockout.reset(current.email, tx);
      return tx.user.update({ where: { id: userId }, data: { totpLastStep: step } });
    });
    await this.challenges.consume(jti);
    return user;
  }

  /**
   * Trava a linha do usuário: as tentativas de uma conta rodam em fila. Sem isso, uma rajada
   * passaria pelo bloqueio antes de a primeira falha ser contada, e o mesmo código valeria duas
   * vezes em paralelo. Quando `work` devolve `null` (código recusado), a transação é confirmada,
   * para a falha contada não se perder, e só então sai o `TOTP_INVALID`.
   */
  private async withUserLock(
    userId: string,
    work: (tx: TenantTx, user: User) => Promise<User | null>,
  ): Promise<User> {
    const result = await this.prisma.tenantTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user?.active) throw unauthorized();
      return work(tx, user);
    });
    if (!result) throw totpInvalid();
    return result;
  }

  /** Respeita o bloqueio e conta a falha (FND-03.7). Devolve o passo aceito ou `null`. */
  private async checkCode(tx: TenantTx, user: User, code: string): Promise<number | null> {
    await this.lockout.assertNotLocked(user.email, tx);
    const step = verifyTotp(this.cipher.decrypt(user.totpSecret!), code, user.totpLastStep);
    if (step === null) await this.lockout.registerFailure(user.email, tx);
    return step;
  }
}
