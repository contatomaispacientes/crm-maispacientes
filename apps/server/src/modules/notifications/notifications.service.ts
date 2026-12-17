import { randomUUID } from 'node:crypto';
import {
  type NotificationData,
  type NotificationGroup,
  type NotificationKind,
  notificationGroupOf,
  parseNotificationData,
  redactEmails,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { runInTenant } from '../../common/tenant/tenant-context';
import type { Prisma } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { NotificationsQueue } from './notifications-queue';

/** Um evento a notificar (contrato da seção 3.4 da spec 09, entre as tarefas 3 e 4). */
export interface NotifyEvent {
  agencyId: string;
  locationId: string;
  kind: NotificationKind;
  /** userIds já resolvidos (`RecipientsService`). */
  recipients: string[];
  /** Quem fez a ação: nunca é notificado do próprio ato. */
  excludeUserId?: string | null;
  /** Por evento; o service sufixa por pessoa (`<dedupeKey>:<userId>`). */
  dedupeKey: string;
  data: NotificationData;
}

/**
 * Tipos cujo e-mail sai pelo job `notification-email` (um por evento). Os demais já têm e-mail
 * próprio, que consulta `emailEnabled`: decisões do cliente vão no resumo `client-decisions-digest`
 * (NOT-02.3) e falha, avisos de conta e convite seguem nos e-mails de antes (NOT-03.1). Assim
 * ninguém recebe o mesmo aviso duas vezes.
 */
export const NOTIFICATION_EMAIL_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>([
  'APPROVAL_REQUESTED',
  'APPROVAL_APPROVED',
  'APPROVAL_CHANGES_REQUESTED',
  'APPROVAL_HELD',
  'REPORT_FAILED',
  // Spec 13 (MTA-03.4): alertas, com o grupo `ALERTS` das preferências.
  'NO_POSTS_SCHEDULED',
  'ENGAGEMENT_DROP',
  'GOALS_BEHIND',
]);

/** Chave gravada para uma pessoa: o único (`user_id`, `dedupe_key`) faz o evento repetido não duplicar. */
export const personalDedupeKey = (dedupeKey: string, userId: string) => `${dedupeKey}:${userId}`;

/**
 * NOT-05.4: e-mail escrito num nome (pessoa, cliente, conta) ou no trecho vira `[e-mail]`. O schema
 * recusa `data` com e-mail; sem isto, um nome de link "dr@clinica.com" faria a decisão do cliente
 * nunca chegar ao sino nem ao resumo.
 */
const redactData = (data: NotificationData): NotificationData =>
  Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      typeof value === 'string' ? redactEmails(value) : value,
    ]),
  ) as NotificationData;

const errorName = (error: unknown) => (error instanceof Error ? error.name : 'unknown');

/**
 * Núcleo das notificações (spec 09, seção 3.4), usado pela api e pelo worker. Grava uma linha por
 * pessoa (sino) e enfileira o e-mail de quem tem o grupo ligado e acabou de receber a linha.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly queue: NotificationsQueue,
  ) {}

  /**
   * NOT-01, NOT-04.2, NOT-04.3, NOT-NF2. Chamado depois do commit da ação; nunca lança: uma falha
   * aqui é logada (só ids) e não desfaz nem atrasa a ação que gerou o evento.
   */
  async notify(e: NotifyEvent): Promise<void> {
    try {
      await this.notifyOrThrow(e);
    } catch (error) {
      this.logger.warn({
        msg: 'notification_failed',
        agencyId: e.agencyId,
        locationId: e.locationId,
        kind: e.kind,
        error: errorName(error),
      });
    }
  }

  /**
   * Como `notify`, mas propaga a falha ao gravar o sino. Para quem é um job e precisa da nova
   * tentativa (alertas, MTA-03): a `dedupe_key` torna a repetição segura. A falha ao enfileirar o
   * e-mail continua só logada.
   */
  notifyOrThrow(e: NotifyEvent): Promise<void> {
    return runInTenant({ agencyId: e.agencyId, locationId: e.locationId }, () => this.write(e));
  }

  /**
   * NOT-04.2: o e-mail do grupo está ligado para a pessoa? Sem linha de preferências, tudo ligado.
   * Usado também pelos e-mails que já existiam (falha, avisos de conta, convite). Na dúvida (erro ao
   * ler), `true`: melhor mandar que perder o aviso.
   */
  async emailEnabled(agencyId: string, userId: string, group: NotificationGroup): Promise<boolean> {
    try {
      const disabled = await this.disabledGroups(agencyId, [userId]);
      return !disabled.get(userId)?.has(group);
    } catch (error) {
      this.logger.warn({
        msg: 'notification_preferences_read_failed',
        agencyId,
        userId,
        error: errorName(error),
      });
      return true;
    }
  }

  private async write(e: NotifyEvent): Promise<void> {
    const data = parseNotificationData(e.kind, redactData(e.data)) as Prisma.InputJsonObject;
    const wanted = [...new Set(e.recipients)].filter((id) => id !== e.excludeUserId);
    if (wanted.length === 0) return;
    // `users` é classe Sistema: só pessoas ativas desta agência recebem, venha de onde vier a lista.
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: wanted }, agencyId: e.agencyId, active: true },
      select: { id: true },
    });
    if (users.length === 0) return;

    // `createManyAndReturn` + `skipDuplicates` (ON CONFLICT DO NOTHING ... RETURNING): só as linhas
    // novas voltam, então o evento repetido não enfileira um segundo e-mail (NOT-04.3).
    const created = await this.prisma.db.notification.createManyAndReturn({
      data: users.map((u) => ({
        id: randomUUID(),
        agencyId: e.agencyId,
        userId: u.id,
        locationId: e.locationId,
        kind: e.kind,
        data,
        dedupeKey: personalDedupeKey(e.dedupeKey, u.id),
      })),
      skipDuplicates: true,
      select: { id: true, userId: true },
    });
    if (created.length === 0 || !NOTIFICATION_EMAIL_KINDS.has(e.kind)) return;

    const group = notificationGroupOf(e.kind);
    const disabled = await this.disabledGroups(
      e.agencyId,
      created.map((n) => n.userId),
    );
    for (const row of created) {
      if (disabled.get(row.userId)?.has(group)) continue;
      try {
        await this.queue.enqueueEmail({
          agencyId: e.agencyId,
          locationId: e.locationId,
          notificationId: row.id,
        });
      } catch (error) {
        // O sino já tem a notificação; o e-mail desta pessoa se perde, os outros seguem.
        this.logger.warn({
          msg: 'notification_email_enqueue_failed',
          notificationId: row.id,
          error: errorName(error),
        });
      }
    }
  }

  /** Grupos com o e-mail desligado, por pessoa (RLS de agência). */
  private async disabledGroups(
    agencyId: string,
    userIds: string[],
  ): Promise<Map<string, Set<NotificationGroup>>> {
    const rows = await runInTenant({ agencyId }, () =>
      this.prisma.db.notificationPreference.findMany({
        where: { agencyId, userId: { in: userIds } },
        select: { userId: true, emailDisabled: true },
      }),
    );
    return new Map(rows.map((r) => [r.userId, new Set(r.emailDisabled as NotificationGroup[])]));
  }
}
