import { type NotificationData, zonedParts } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { MailAdapter, type MailMessage } from '../../integrations/mail/mail.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { postLink } from '../posts/post-failed-mail';
import { escapeHtml } from '../users/invite-email';
import { MAIL_QUEUE } from '../users/mail-queue';
import { NotificationsService } from './notifications.service';
import { withPreferencesFooter } from './preferences-footer';

export const CLIENT_DECISIONS_DIGEST_JOB = 'client-decisions-digest';

/** NOT-02.3: as decisões do cliente que chegam em até 10 min vão num e-mail só por pessoa. */
export const DIGEST_WINDOW_MS = 10 * 60_000;
/** Folga depois do fim da janela: a última decisão da janela já está gravada quando o job roda. */
export const DIGEST_GRACE_MS = 15_000;

const ENQUEUE_TIMEOUT_MS = 3_000;

const CLIENT_KINDS = ['CLIENT_APPROVED', 'CLIENT_CHANGES_REQUESTED'] as const;
type ClientKind = (typeof CLIENT_KINDS)[number];

/** Só ids e o início da janela (ms): o worker monta a lista e o destino na hora. */
export interface ClientDecisionsDigestJob extends TenantJobData {
  locationId: string;
  linkId: string;
  userId: string;
  windowStart: number;
}

/** Janela fixa de 10 min que contém o instante (o mesmo relógio grava e lê: `created_at`). */
export const digestWindowStart = (at: Date) => Math.floor(at.getTime() / DIGEST_WINDOW_MS) * DIGEST_WINDOW_MS;

export const digestJobId = (linkId: string, userId: string, windowStart: number) =>
  `digest-${linkId}-${userId}-${windowStart}`;

/** Enfileira o resumo da janela de cada notificação `CLIENT_*` nova (api). */
@Injectable()
export class ClientDecisionsDigestQueue {
  constructor(@InjectQueue(MAIL_QUEUE) private readonly queue: Queue<ClientDecisionsDigestJob>) {}

  /** `jobId` fixo da janela: a segunda decisão da janela não cria outro job (NOT-04.3). */
  async enqueue(data: ClientDecisionsDigestJob, now = Date.now()): Promise<void> {
    const delay = Math.max(0, data.windowStart + DIGEST_WINDOW_MS + DIGEST_GRACE_MS - now);
    const queue = {
      add: (name: string, payload: ClientDecisionsDigestJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, {
          ...opts,
          delay,
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: { age: 86_400 },
          removeOnFail: { age: 7 * 86_400 },
        }),
    };
    // Redis fora não pode pendurar a resposta de quem decidiu: o BullMQ espera a conexão voltar.
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar o resumo')), ENQUEUE_TIMEOUT_MS);
    });
    try {
      await Promise.race([
        enqueueForTenant(queue, CLIENT_DECISIONS_DIGEST_JOB, data, {
          jobId: digestJobId(data.linkId, data.userId, data.windowStart),
        }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface DigestLine {
  /** "17/05 às 09:30" no fuso da sub-conta, ou nulo sem horário. */
  when: string | null;
  approved: boolean;
  excerpt: string | null;
  link: string;
}

export interface ClientDecisionsContent {
  to: string;
  name: string;
  clientName: string | null;
  locationName: string;
  lines: DigestLine[];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** E-mail do resumo (NOT-02.3): cada post com o horário, a decisão e o link. */
export function clientDecisionsEmail(input: ClientDecisionsContent): MailMessage {
  const who = input.clientName?.trim() || 'O cliente';
  const count = input.lines.length;
  const intro = `${who} decidiu sobre ${count} ${count === 1 ? 'post' : 'posts'} de ${input.locationName}:`;
  const describe = (l: DigestLine) =>
    `${l.when ? `Post de ${l.when}` : 'Post sem horário'}: ` +
    (l.approved ? 'aprovado' : `pediu ajuste${l.excerpt ? ` ("${l.excerpt}")` : ''}`);
  return {
    to: input.to,
    subject: `${who} decidiu sobre ${count === 1 ? 'um post' : `${count} posts`} de ${input.locationName}`,
    text:
      `Olá, ${input.name}.\n\n${intro}\n\n` +
      input.lines.map((l) => `- ${describe(l)}\n  ${l.link}`).join('\n') +
      '\n',
    html: [
      `<p>Olá, ${escapeHtml(input.name)}.</p>`,
      `<p>${escapeHtml(intro)}</p>`,
      `<ul>${input.lines
        .map((l) => `<li>${escapeHtml(describe(l))} · <a href="${escapeHtml(l.link)}">Abrir o post</a></li>`)
        .join('')}</ul>`,
    ].join('\n'),
  };
}

/** Consumidor do job `mail/client-decisions-digest`. Roda no contexto do tenant do job (RLS). */
@Injectable()
export class ClientDecisionsDigestMailer {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailAdapter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async send(job: ClientDecisionsDigestJob): Promise<void> {
    const { agencyId, locationId, linkId, userId, windowStart } = job;
    const user = await this.prisma.db.user.findFirst({
      where: {
        id: userId,
        agencyId,
        active: true,
        OR: [{ agencyRole: { in: ['OWNER', 'ADMIN'] } }, { memberships: { some: { locationId, agencyId } } }],
      },
      select: { name: true, email: true },
    });
    if (!user) return;
    // NOT-04.2: o e-mail desligado não sai; a notificação no sino já existe.
    if (!(await this.notifications.emailEnabled(agencyId, userId, 'APPROVAL'))) return;

    const rows = await this.prisma.db.notification.findMany({
      where: {
        userId,
        locationId,
        kind: { in: [...CLIENT_KINDS] },
        createdAt: { gte: new Date(windowStart), lt: new Date(windowStart + DIGEST_WINDOW_MS) },
        data: { path: ['linkId'], equals: linkId },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { kind: true, data: true },
    });
    if (rows.length === 0) return;

    const decisions = rows.map((row) => ({
      kind: row.kind as ClientKind,
      data: row.data as unknown as NotificationData<ClientKind>,
    }));
    const postIds = [...new Set(decisions.map((d) => d.data.postId))];
    const [location, posts] = await Promise.all([
      this.prisma.db.location.findFirstOrThrow({
        where: { id: locationId },
        select: { name: true, timezone: true },
      }),
      this.prisma.db.post.findMany({
        where: { id: { in: postIds }, locationId },
        select: { id: true, scheduledAt: true, plannedAt: true },
      }),
    ]);
    const at = new Map(posts.map((p) => [p.id, p.scheduledAt ?? p.plannedAt]));
    const when = (postId: string) => {
      const instant = at.get(postId);
      if (!instant) return null;
      const p = zonedParts(instant, location.timezone);
      return `${pad(p.day)}/${pad(p.month)} às ${pad(p.hour)}:${pad(p.minute)}`;
    };
    const last = decisions[decisions.length - 1]!;
    const message = clientDecisionsEmail({
      to: user.email,
      name: user.name,
      clientName: last.data.clientName,
      locationName: location.name,
      lines: decisions.map((d) => ({
        when: when(d.data.postId),
        approved: d.kind === 'CLIENT_APPROVED',
        excerpt: 'excerpt' in d.data ? d.data.excerpt : null,
        link: postLink(this.env.APP_URL, locationId, d.data.postId),
      })),
    });
    await this.mail.send(withPreferencesFooter(message, this.env.APP_URL));
  }
}
