import {
  type NotificationData,
  type NotificationGroup,
  type NotificationKind,
  notificationDetail,
  notificationGroupOf,
  notificationHref,
  notificationTitle,
} from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { MailAdapter, type MailMessage } from '../../integrations/mail/mail.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { escapeHtml } from '../users/invite-email';
import type { NotificationEmailJob } from './notifications-queue';
import { withPreferencesFooter } from './preferences-footer';
import { NotificationsService } from './notifications.service';

const trimSlash = (url: string) => url.replace(/\/+$/, '');

export interface NotificationEmailContent {
  to: string;
  name: string;
  locationName: string;
  kind: NotificationKind;
  locationId: string;
  data: NotificationData;
  appUrl: string;
}

/**
 * E-mail de um evento (spec 09, 3.4): título do shared, sub-conta, trecho e link do destino, com o
 * rodapé de preferências comum aos avisos (NOT-04.4, `withPreferencesFooter`).
 */
export function notificationEmail(input: NotificationEmailContent): MailMessage {
  const title = notificationTitle(input.kind, input.data);
  const detail = notificationDetail(input.kind, input.data);
  const link = `${trimSlash(input.appUrl)}${notificationHref(input.kind, input.locationId, input.data)}`;
  const intro = `${title} em ${input.locationName}.`;
  // Nos alertas (spec 13), o detalhe são números do sistema (taxas, metas), não a fala de alguém:
  // vai como linha comum, sem aspas nem citação.
  const quoted = notificationGroupOf(input.kind) !== 'ALERTS';
  return withPreferencesFooter(
    {
      to: input.to,
      subject: `${title} · ${input.locationName}`,
      text:
        `Olá, ${input.name}.\n\n${intro}\n` +
        (detail ? (quoted ? `\n“${detail}”\n` : `\n${detail}\n`) : '') +
        `\nVeja na plataforma:\n${link}\n`,
      html: [
        `<p>Olá, ${escapeHtml(input.name)}.</p>`,
        `<p>${escapeHtml(intro)}</p>`,
        ...(detail
          ? [quoted ? `<blockquote>${escapeHtml(detail)}</blockquote>` : `<p>${escapeHtml(detail)}</p>`]
          : []),
        `<p><a href="${escapeHtml(link)}">Abrir na plataforma</a></p>`,
        `<p>Se o botão não abrir, copie este endereço:<br>${escapeHtml(link)}</p>`,
      ].join('\n'),
    },
    input.appUrl,
  );
}

/** Consumidor do job `notifications/notification-email`. Roda no contexto do tenant do job (RLS). */
@Injectable()
export class NotificationEmailMailer {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailAdapter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Devolve se o e-mail saiu (sem nada da pessoa: o resultado vai para o Redis). */
  async send(job: NotificationEmailJob): Promise<boolean> {
    const { agencyId, locationId, notificationId } = job;
    const notification = await this.prisma.db.notification.findFirst({
      where: { id: notificationId, agencyId, locationId },
      select: {
        userId: true,
        kind: true,
        data: true,
        location: { select: { name: true, status: true } },
      },
    });
    // Apagada (limpeza, pessoa ou sub-conta removida) ou sub-conta arquivada: nada a avisar.
    if (!notification || notification.location.status !== 'ACTIVE') return false;
    const user = await this.prisma.db.user.findFirst({
      where: {
        id: notification.userId,
        agencyId,
        active: true,
        // NOT-01.6: quem perdeu o acesso à sub-conta também não recebe o e-mail.
        OR: [{ agencyRole: { in: ['OWNER', 'ADMIN'] } }, { memberships: { some: { locationId, agencyId } } }],
      },
      select: { name: true, email: true },
    });
    if (!user) return false;
    const kind = notification.kind as NotificationKind;
    const group: NotificationGroup = notificationGroupOf(kind);
    // A preferência pode ter mudado entre a gravação e o envio (NOT-04.2).
    if (!(await this.notifications.emailEnabled(agencyId, notification.userId, group))) return false;
    await this.mail.send(
      notificationEmail({
        to: user.email,
        name: user.name,
        locationName: notification.location.name,
        kind,
        locationId,
        data: notification.data as unknown as NotificationData,
        appUrl: this.env.APP_URL,
      }),
    );
    return true;
  }
}
