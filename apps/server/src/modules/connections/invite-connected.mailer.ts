import { createHash } from 'node:crypto';
import { PLATFORM_LABELS, type SocialPlatform } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { MailAdapter, type MailMessage } from '../../integrations/mail/mail.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { withPreferencesFooter } from '../notifications/preferences-footer';
import { escapeHtml } from '../users/invite-email';
import type { InviteAccountsConnectedJob } from '../users/mail-queue';
import { RecipientsService } from '../users/recipients.service';
import { accountsLink } from './connection-notice.mailer';

export interface InviteConnectedContent {
  to: string;
  name: string;
  locationName: string;
  accounts: Array<{ name: string; platform: SocialPlatform }>;
  link: string;
}

/** E-mail do CON-10.7: a sub-conta, a rede e o nome de cada conta conectada pelo convite. */
export function inviteConnectedEmail(input: InviteConnectedContent): MailMessage {
  const lines = input.accounts.map((a) => `${a.name} (${PLATFORM_LABELS[a.platform]})`);
  const intro = `O cliente ${input.locationName} conectou pelo convite:`;
  return {
    to: input.to,
    subject: `${input.locationName}: contas conectadas pelo convite`,
    text: `Olá, ${input.name}.\n\n${intro}\n${lines.map((l) => `- ${l}`).join('\n')}\n\nVeja as contas:\n${input.link}\n`,
    html: [
      `<p>Olá, ${escapeHtml(input.name)}.</p>`,
      `<p>${escapeHtml(intro)}</p>`,
      `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
      `<p><a href="${escapeHtml(input.link)}">Abrir as contas conectadas</a></p>`,
    ].join('\n'),
  };
}

/** Consumidor do job `mail/invite-accounts-connected`. Roda no contexto do tenant do job. */
@Injectable()
export class InviteConnectedMailer {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly recipients: RecipientsService,
    private readonly mail: MailAdapter,
    @Inject(ENV) private readonly env: Env,
    private readonly notifications: NotificationsService,
  ) {}

  async send(job: InviteAccountsConnectedJob): Promise<void> {
    const { agencyId, locationId, inviteId, accountIds } = job;
    const invite = await this.prisma.db.socialConnectInvite.findFirst({
      where: { id: inviteId, locationId },
      select: { createdBy: true, location: { select: { name: true } } },
    });
    if (!invite) return;
    const accounts = await this.prisma.db.socialAccount.findMany({
      where: { id: { in: accountIds }, locationId },
      select: { name: true, platform: true },
      orderBy: [{ platform: 'asc' }, { name: 'asc' }],
    });
    if (accounts.length === 0) return;
    const base = {
      locationName: invite.location.name,
      accounts,
      link: accountsLink(this.env.APP_URL, locationId),
    };
    const recipients = await this.recipients.inviteAccountsConnected(agencyId, locationId, invite.createdBy);
    // Spec 09 (NOT-03.1): o sino para as mesmas pessoas, uma vez por confirmação (as contas do job).
    const batch = createHash('sha256')
      .update([...accountIds].sort().join(','))
      .digest('hex')
      .slice(0, 16);
    await this.notifications.notify({
      agencyId,
      locationId,
      kind: 'INVITE_ACCOUNTS_CONNECTED',
      recipients: recipients.map((r) => r.userId),
      dedupeKey: `invite-connected:${inviteId}:${batch}`,
      data: { inviteId, count: accounts.length },
    });
    for (const to of recipients) {
      // NOT-04.2: e-mail de Conexões desligado não sai; o sino fica.
      if (!(await this.notifications.emailEnabled(agencyId, to.userId, 'CONNECTIONS'))) continue;
      const message = inviteConnectedEmail({ ...base, to: to.email, name: to.name });
      await this.mail.send(withPreferencesFooter(message, this.env.APP_URL));
    }
  }
}
