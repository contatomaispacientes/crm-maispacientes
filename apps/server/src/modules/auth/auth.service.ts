import { randomBytes } from 'node:crypto';
import type {
  AuthUser,
  LoginInput,
  MeResponse,
  SessionResponse,
  TokenScope,
  TotpSetupStepResponse,
  TotpStepResponse,
} from '@crmsociais/shared';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { unauthorized } from '../../common/auth/auth.errors';
import { hmacHex } from '../../common/security/hmac';
import { hashPassword, verifyPassword } from '../../common/security/password-hasher';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { User } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { invalidCredentials } from './auth.errors';
import { LockoutService } from './lockout.service';
import { REFRESH_TTL_MS } from './refresh-cookie';
import { requiresTotp } from './role-rules';
import { TotpChallengeService } from './totp-challenge.service';

export interface IssuedSession extends SessionResponse {
  refreshToken: string;
}

/**
 * Login, rotação do refresh e saída (FND-02). `users` e `refresh_tokens` são da classe Sistema
 * (sem RLS): o login precisa achar a conta antes de existir uma agência no contexto.
 */
@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  /** Conferido quando não há conta ou senha: o tempo de resposta não revela quem existe. */
  private dummyHash = '';

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly jwt: JwtService,
    private readonly lockout: LockoutService,
    private readonly challenges: TotpChallengeService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async onModuleInit() {
    this.dummyHash = await hashPassword(randomBytes(32).toString('base64url'));
  }

  /** Primeira etapa. A senha certa abre a sessão, a etapa do código ou a configuração (FND-03). */
  async login({
    email,
    password,
  }: LoginInput): Promise<IssuedSession | TotpStepResponse | TotpSetupStepResponse> {
    await this.lockout.assertNotLocked(email);
    const user = await this.prisma.db.user.findUnique({ where: { email } });
    // Sempre há um argon2id a conferir, mesmo sem conta ou com convite pendente.
    const passwordOk = await verifyPassword(user?.passwordHash ?? this.dummyHash, password).catch(
      () => false,
    );
    if (!user?.passwordHash || !passwordOk || !user.active) {
      await this.lockout.registerFailure(email);
      await this.recordLoginFailure(user, passwordOk);
      throw invalidCredentials();
    }

    // Com 2 etapas o login ainda não acabou: o contador só zera depois do código (FND-03.7).
    if (user.totpEnabledAt) {
      return { step: 'TOTP', challengeToken: await this.challenges.issue(user.id) };
    }
    await this.lockout.reset(email);
    // Sem refresh: quem precisa das 2 etapas e não tem só consegue configurá-las (FND-03.3).
    if (requiresTotp(user.agencyRole)) {
      return { step: 'TOTP_SETUP', accessToken: await this.signAccess(user, 'totp_setup') };
    }
    return this.completeLogin(user);
  }

  /** O login terminou, com ou sem a etapa do código: abre a sessão e registra (FND-10.1). */
  async completeLogin(user: User): Promise<IssuedSession> {
    const session = await this.openSession(user);
    this.actAs(user);
    await this.audit.record({
      action: 'auth.login',
      entity: 'user',
      entityId: user.id,
      data: { twoFactor: user.totpEnabledAt !== null },
    });
    return session;
  }

  /** Sessão completa: access de 15 min e um refresh novo (FND-02.1). */
  async openSession(user: User): Promise<IssuedSession> {
    await this.prisma.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return {
      accessToken: await this.signAccess(user),
      refreshToken: await this.prisma.tenantTransaction((tx) => this.createRefresh(tx, user.id)),
      user: toAuthUser(user),
    };
  }

  /** Rotação (FND-02.3) e detecção de reuso (FND-02.4). */
  async refresh(token: string | undefined): Promise<{ accessToken: string; refreshToken: string }> {
    if (!token) throw unauthorized();
    const tokenHash = this.hashToken(token);
    const owner = await this.prisma.db.refreshToken.findUnique({
      where: { tokenHash },
      select: { userId: true, user: { select: { agencyId: true } } },
    });
    if (!owner) throw unauthorized();
    // Antes de abrir a transação: é a agência que o RLS confere na linha de auditoria.
    this.actAs({ id: owner.userId, agencyId: owner.user.agencyId });

    // Recusas devolvem `null` em vez de lançar: a revogação precisa ser confirmada no banco.
    const rotated = await this.prisma.tenantTransaction(async (tx) => {
      // Trava o usuário: renovações simultâneas rodam em fila, e a segunda enxerga o reuso e
      // revoga também o token que a primeira acabou de emitir.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${owner.userId}::uuid FOR UPDATE`;
      const record = await tx.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
      if (!record) return null;
      if (record.revokedAt) {
        await this.revokeAll(tx, record.userId);
        await this.audit.record(
          { action: 'auth.refresh_reuse', entity: 'user', entityId: record.userId },
          tx,
        );
        this.logger.warn({ msg: 'auth.refresh_reuse', userId: record.userId });
        return null;
      }
      const now = Date.now();
      const idle = record.lastUsedAt.getTime() < now - REFRESH_TTL_MS;
      // Sem as 2 etapas que o papel exige, não há sessão completa para renovar (FND-03.3).
      const missingTotp = requiresTotp(record.user.agencyRole) && !record.user.totpEnabledAt;
      if (record.expiresAt.getTime() <= now || idle || !record.user.active || missingTotp) return null;

      await tx.refreshToken.update({
        where: { id: record.id },
        data: { revokedAt: new Date(), lastUsedAt: new Date() },
      });
      return { user: record.user, refreshToken: await this.createRefresh(tx, record.userId) };
    });

    if (!rotated) throw unauthorized();
    return { accessToken: await this.signAccess(rotated.user), refreshToken: rotated.refreshToken };
  }

  /** FND-02.7. Só em requisição autenticada: o contexto já diz quem é. */
  async logout(userId: string, token: string | undefined): Promise<void> {
    await this.revokeRefresh(userId, token);
    await this.audit.record({ action: 'auth.logout', entity: 'user', entityId: userId });
  }

  /** Revoga só o refresh dado, e só se for do próprio usuário. */
  async revokeRefresh(userId: string, token: string | undefined): Promise<void> {
    if (!token) return;
    await this.prisma.db.refreshToken.updateMany({
      where: { tokenHash: this.hashToken(token), userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async me({ sub, agencyId }: AccessTokenPayload): Promise<MeResponse> {
    const user = await this.prisma.db.user.findFirst({ where: { id: sub, agencyId, active: true } });
    if (!user) throw unauthorized();
    return {
      user: toAuthUser(user),
      agencyRole: user.agencyRole,
      totpEnabled: user.totpEnabledAt !== null,
      totpRequired: requiresTotp(user.agencyRole),
    };
  }

  /** Uma linha só para conta que existe: sem ela não há agência a quem atribuir (FND-10.1). */
  private async recordLoginFailure(user: User | null, passwordOk: boolean): Promise<void> {
    if (!user) {
      this.logger.warn({ msg: 'auth.login_failed', reason: 'UNKNOWN_EMAIL' });
      return;
    }
    this.actAs(user);
    const reason = !user.passwordHash ? 'INVITE_PENDING' : !passwordOk ? 'WRONG_PASSWORD' : 'INACTIVE';
    await this.audit.record({
      action: 'auth.login_failed',
      entity: 'user',
      entityId: user.id,
      data: { reason },
    });
  }

  /** Rota pública: o contexto passa a ser o da conta em questão, para o RLS e a auditoria. */
  private actAs({ id, agencyId }: Pick<User, 'id' | 'agencyId'>): void {
    tenantContext.set({ userId: id, agencyId });
  }

  private signAccess(user: User, scope: TokenScope = 'full'): Promise<string> {
    const payload: AccessTokenPayload = {
      sub: user.id,
      agencyId: user.agencyId,
      agencyRole: user.agencyRole,
      scope,
    };
    return this.jwt.signAsync(payload);
  }

  /** Refresh opaco de 32 bytes; o banco guarda só o HMAC. */
  private async createRefresh(tx: TenantTx, userId: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await tx.refreshToken.create({
      data: { userId, tokenHash: this.hashToken(token), expiresAt: new Date(Date.now() + REFRESH_TTL_MS) },
    });
    return token;
  }

  private revokeAll(tx: TenantTx, userId: string) {
    return tx.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private hashToken(token: string): string {
    return hmacHex(`refresh:${token}`, this.env.HASH_SECRET);
  }
}

function toAuthUser({ id, name, email, agencyRole }: User): AuthUser {
  return { id, name, email, agencyRole };
}
