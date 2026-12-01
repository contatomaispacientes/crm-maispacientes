import { type InviteAcceptInput, passwordProblemLabels, validatePassword } from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { hashPassword } from '../../common/security/password-hasher';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { hashInviteToken } from './invite-token';
import { inviteInvalid, passwordPolicy } from './users.errors';

/** Lado público do convite (FND-05.2, FND-05.3): quem chama só tem o token. */
@Injectable()
export class InvitesService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  async inspect(token: string): Promise<{ name: string; email: string }> {
    const { user } = await this.lookUp(token);
    return { name: user.name, email: user.email };
  }

  /** Define a senha e queima o link. Não abre sessão. */
  async accept({ token, password }: InviteAcceptInput): Promise<void> {
    const { user } = await this.lookUp(token);
    const reasons = validatePassword(password, user.email);
    if (reasons.length > 0) {
      throw passwordPolicy(reasons, reasons.map((reason) => passwordProblemLabels[reason]).join('. '));
    }
    // O argon2 é lento de propósito: fora da transação, para não segurar a trava.
    const passwordHash = await hashPassword(password);

    tenantContext.set({ agencyId: user.agencyId, userId: user.id });
    await this.prisma.tenantTransaction(async (tx) => {
      // Primeiro o usuário, na mesma ordem do reenvio (senão os dois podem travar um ao outro).
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
      // Relido com a trava: outro aceite, um reenvio ou uma desativação podem ter passado antes.
      const invite = await this.findOpen(tx, token);
      await tx.userInvite.update({ where: { id: invite.id }, data: { usedAt: new Date() } });
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await this.audit.record({ action: 'user.invite_accepted', entity: 'user', entityId: user.id }, tx);
    });
  }

  /** Consulta avulsa, ainda sem agência no contexto: `users` e `user_invites` não têm RLS. */
  private lookUp(token: string) {
    return this.prisma.tenantTransaction((tx) => this.findOpen(tx, token));
  }

  /** FND-05.3: inexistente, expirado, usado ou de quem não está pendente têm a mesma resposta. */
  private async findOpen(tx: TenantTx, token: string) {
    const invite = await tx.userInvite.findUnique({
      where: { tokenHash: hashInviteToken(token) },
      include: { user: true },
    });
    const open =
      invite &&
      !invite.usedAt &&
      invite.expiresAt.getTime() > Date.now() &&
      invite.user.active &&
      invite.user.passwordHash === null;
    if (!open) throw inviteInvalid();
    return invite;
  }
}
