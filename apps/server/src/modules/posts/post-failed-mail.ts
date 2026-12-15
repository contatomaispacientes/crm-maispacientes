import { PLATFORM_LABELS, type SocialPlatform } from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { runInTenant, tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { REDIS, whenRedisReady } from '../../infra/redis/redis.module';
import { MailAdapter, type MailMessage } from '../../integrations/mail/mail.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { withPreferencesFooter } from '../notifications/preferences-footer';
import { escapeHtml } from '../users/invite-email';
import { MailQueue, type PostFailedJob } from '../users/mail-queue';
import { RecipientsService } from '../users/recipients.service';

/** Regra 10: no máximo um e-mail por post a cada hora (AGE-08.6). */
export const POST_FAILED_LOCK_TTL_S = 3_600;
export const postFailedLockKey = (postId: string) => `post-failed-mail:${postId}`;

const REDIS_TIMEOUT_MS = 2_000;

const withTimeout = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis indisponível')), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

export const postLink = (appUrl: string, locationId: string, postId: string) =>
  `${appUrl.replace(/\/+$/, '')}/l/${locationId}/posts/${postId}`;

export interface FailedTargetLine {
  platform: SocialPlatform;
  accountName: string;
  /** Motivo em pt-BR, do shared (`failure_message`); nunca o texto cru da rede. */
  message: string;
}

export interface PostFailedContent {
  to: string;
  name: string;
  locationName: string;
  targets: FailedTargetLine[];
  link: string;
}

/** E-mail da falha (AGE-08.6): rede, conta, motivo e link. Sem legenda nem dado de acesso. */
export function postFailedEmail(input: PostFailedContent): MailMessage {
  const lines = input.targets.map((t) => `${PLATFORM_LABELS[t.platform]} · ${t.accountName}: ${t.message}`);
  const intro =
    input.targets.length === 1
      ? `Um post do cliente ${input.locationName} não foi publicado.`
      : `Um post do cliente ${input.locationName} não foi publicado em ${input.targets.length} contas.`;
  return {
    to: input.to,
    subject: `Falha ao publicar um post de ${input.locationName}`,
    text:
      `Olá, ${input.name}.\n\n${intro}\n\n${lines.map((l) => `- ${l}`).join('\n')}\n\n` +
      `Veja o post e tente de novo por aqui:\n${input.link}\n`,
    html: [
      `<p>Olá, ${escapeHtml(input.name)}.</p>`,
      `<p>${escapeHtml(intro)}</p>`,
      `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`,
      `<p><a href="${escapeHtml(input.link)}">Abrir o post</a></p>`,
      `<p>Se o botão não abrir, copie este endereço:<br>${escapeHtml(input.link)}</p>`,
    ].join('\n'),
  };
}

/** Consumidor do job `mail/post-failed`. Roda no contexto do tenant do job (RLS). */
@Injectable()
export class PostFailedMailer {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly recipients: RecipientsService,
    private readonly mail: MailAdapter,
    @Inject(ENV) private readonly env: Env,
    private readonly notifications: NotificationsService,
  ) {}

  async send(job: PostFailedJob): Promise<void> {
    const { agencyId, locationId, postId } = job;
    const post = await this.prisma.db.post.findFirst({
      where: { id: postId, locationId, deletedAt: null },
      select: {
        createdBy: true,
        location: { select: { name: true } },
        targets: {
          where: { status: 'FAILED' },
          select: {
            id: true,
            attempt: true,
            platform: true,
            failureMessage: true,
            account: { select: { name: true } },
          },
          orderBy: [{ statusChangedAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    // Apagado ou já sem falha (nova tentativa manual antes do envio): o aviso perdeu o sentido.
    if (!post || post.targets.length === 0) return;

    const base = {
      locationName: post.location.name,
      targets: post.targets.map((t) => ({
        platform: t.platform,
        accountName: t.account.name,
        message: t.failureMessage ?? 'A publicação falhou.',
      })),
      link: postLink(this.env.APP_URL, locationId, postId),
    };
    const recipients = await this.recipients.postFailed(agencyId, locationId, post.createdBy);
    // Spec 09 (NOT-03.1): o sino para as mesmas pessoas, uma vez por falha (a última do post).
    const last = post.targets[post.targets.length - 1]!;
    await this.notifications.notify({
      agencyId,
      locationId,
      kind: 'POST_FAILED',
      recipients: recipients.map((r) => r.userId),
      dedupeKey: `post-failed:${last.id}:${last.attempt}`,
      data: { postId, targetId: last.id, accountName: last.account.name },
    });
    for (const to of recipients) {
      // NOT-04.2: e-mail de Publicação desligado não sai; o sino fica.
      if (!(await this.notifications.emailEnabled(agencyId, to.userId, 'PUBLISHING'))) continue;
      const message = postFailedEmail({ ...base, to: to.email, name: to.name });
      await this.mail.send(withPreferencesFooter(message, this.env.APP_URL));
    }
  }
}

/**
 * Regra 10: chamado no contexto do tenant do job, depois que um destino foi a `FAILED` pelo
 * sistema (já gravado). Trava o post
 * por 1 h no Redis e enfileira o e-mail com 60 s de atraso, para juntar as falhas do mesmo minuto.
 * Redis fora: envia na hora, sem a trava (melhor repetir que não avisar). Nunca lança: o aviso
 * não pode desfazer nem atrasar a transição do destino.
 */
@Injectable()
export class PostFailedNotifier {
  private readonly logger = new Logger(PostFailedNotifier.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly queue: MailQueue,
    private readonly mailer: PostFailedMailer,
  ) {}

  async notify(locationId: string, postId: string): Promise<void> {
    try {
      const { agencyId } = tenantContext.get();
      if (!agencyId) throw new Error('e-mail de falha sem agência no contexto');
      const data: PostFailedJob = { agencyId, locationId, postId };
      let locked: string | null;
      try {
        locked = await withTimeout(
          whenRedisReady(this.redis).then(() =>
            this.redis.set(postFailedLockKey(data.postId), '1', 'EX', POST_FAILED_LOCK_TTL_S, 'NX'),
          ),
          REDIS_TIMEOUT_MS,
        );
      } catch {
        await this.sendNow(data, 'redis_down');
        return;
      }
      if (locked !== 'OK') return;
      try {
        await this.queue.enqueuePostFailed(data);
      } catch {
        try {
          await this.sendNow(data, 'enqueue_failed');
        } catch (error) {
          // Nada saiu: solta a trava para a próxima falha do post avisar de novo.
          await withTimeout(this.redis.del(postFailedLockKey(postId)), REDIS_TIMEOUT_MS).catch(
            () => undefined,
          );
          throw error;
        }
      }
    } catch (error) {
      this.logger.warn({
        msg: 'post_failed_mail_error',
        locationId,
        postId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  private async sendNow(data: PostFailedJob, reason: string): Promise<void> {
    this.logger.warn({
      msg: 'post_failed_mail_direct',
      locationId: data.locationId,
      postId: data.postId,
      reason,
    });
    await runInTenant({ agencyId: data.agencyId, locationId: data.locationId }, () => this.mailer.send(data));
  }
}
