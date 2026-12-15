import {
  daysLeft,
  PLATFORM_LABELS,
  REAUTH_REASON_LABELS,
  type SocialNoticeKind,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { MailAdapter, type MailMessage } from '../../integrations/mail/mail.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { withPreferencesFooter } from '../notifications/preferences-footer';
import { escapeHtml } from '../users/invite-email';
import type { ConnectionNoticeJob } from '../users/mail-queue';
import { RecipientsService } from '../users/recipients.service';

export interface ConnectionNoticeContent {
  to: string;
  name: string;
  accountName: string;
  platform: SocialPlatform;
  locationName: string;
  kind: SocialNoticeKind;
  /** Motivo legível (NEEDS_REAUTH) ou dias restantes (EXPIRY_*). */
  reasonLabel: string | null;
  days: number | null;
  link: string;
}

export const accountsLink = (appUrl: string, locationId: string) =>
  `${appUrl.replace(/\/+$/, '')}/l/${locationId}/contas`;

/** E-mail do aviso (CON-06.2, CON-06.3): conta, rede, motivo ou prazo e o link de reconexão. */
export function connectionNoticeEmail(input: ConnectionNoticeContent): MailMessage {
  const network = PLATFORM_LABELS[input.platform];
  const account = `${input.accountName} (${network})`;
  const [subject, situation] =
    input.kind === 'NEEDS_REAUTH'
      ? [
          `Reconecte a conta ${account}`,
          `A conta ${account} do cliente ${input.locationName} precisa ser reconectada. ` +
            `Motivo: ${input.reasonLabel ?? 'A rede recusou o acesso'}. ` +
            'Enquanto isso, os posts dessa conta não são publicados.',
        ]
      : [
          input.days === 0
            ? `O acesso à conta ${account} vence hoje`
            : `O acesso à conta ${account} vence em ${input.days} dia(s)`,
          `O acesso à conta ${account} do cliente ${input.locationName} ` +
            (input.days === 0 ? 'vence hoje' : `vence em ${input.days} dia(s)`) +
            '. Reconecte antes disso para não perder publicações.',
        ];
  return {
    to: input.to,
    subject,
    text: `Olá, ${input.name}.\n\n${situation}\n\nReconecte por aqui:\n${input.link}\n`,
    html: [
      `<p>Olá, ${escapeHtml(input.name)}.</p>`,
      `<p>${escapeHtml(situation)}</p>`,
      `<p><a href="${escapeHtml(input.link)}">Abrir as contas conectadas</a></p>`,
      `<p>Se o botão não abrir, copie este endereço:<br>${escapeHtml(input.link)}</p>`,
    ].join('\n'),
  };
}

/** Consumidor do job `mail/connection-notice`. Roda no contexto do tenant do job. */
@Injectable()
export class ConnectionNoticeMailer {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly recipients: RecipientsService,
    private readonly mail: MailAdapter,
    @Inject(ENV) private readonly env: Env,
    private readonly notifications: NotificationsService,
  ) {}

  async send(job: ConnectionNoticeJob, now = new Date()): Promise<void> {
    const { agencyId, locationId, accountId, kind } = job;
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, locationId },
      select: {
        name: true,
        platform: true,
        status: true,
        statusReason: true,
        noticeCycle: true,
        grant: { select: { reauthAt: true } },
        location: { select: { name: true } },
      },
    });
    if (!account) return;
    // O aviso perdeu o sentido (reconectada ou desconectada antes do envio): não manda.
    if (kind === 'NEEDS_REAUTH' && account.status !== 'NEEDS_REAUTH') return;
    if (kind !== 'NEEDS_REAUTH' && (account.status !== 'ACTIVE' || !account.grant?.reauthAt)) return;

    const base = {
      accountName: account.name,
      platform: account.platform,
      locationName: account.location.name,
      kind,
      reasonLabel: account.statusReason ? REAUTH_REASON_LABELS[account.statusReason] : null,
      days: account.grant?.reauthAt ? daysLeft(account.grant.reauthAt, now) : null,
      link: accountsLink(this.env.APP_URL, locationId),
    };
    const recipients = await this.recipients.connectionNotice(agencyId, locationId);
    // Spec 09 (NOT-03.1): o sino para as mesmas pessoas, um por conta, marco e ciclo (como o aviso).
    await this.notifications.notify({
      agencyId,
      locationId,
      kind: kind === 'NEEDS_REAUTH' ? 'ACCOUNT_NEEDS_REAUTH' : 'ACCOUNT_EXPIRING',
      recipients: recipients.map((r) => r.userId),
      dedupeKey: `account-notice:${accountId}:${kind}:${account.noticeCycle}`,
      data:
        kind === 'NEEDS_REAUTH'
          ? { accountId, accountName: account.name }
          : { accountId, accountName: account.name, days: base.days ?? 0 },
    });
    for (const to of recipients) {
      // NOT-04.2: e-mail de Conexões desligado não sai; o sino fica.
      if (!(await this.notifications.emailEnabled(agencyId, to.userId, 'CONNECTIONS'))) continue;
      const message = connectionNoticeEmail({ ...base, to: to.email, name: to.name });
      await this.mail.send(withPreferencesFooter(message, this.env.APP_URL));
    }
  }
}
