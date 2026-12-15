import {
  type NotificationDto,
  type NotificationGroup,
  type NotificationListQueryParsed,
  type NotificationListResponse,
  type NotificationPreferencesBodyInput,
  type NotificationPreferencesDto,
  NOTIFICATION_GROUPS,
  type UnreadCountResponse,
} from '@crmsociais/shared';
import { BadRequestException, Injectable } from '@nestjs/common';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import type { Prisma } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { notificationNotFound } from './notifications.errors';

interface Cursor {
  createdAt: Date;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cursor opaco (base64url de `<createdAt ISO>|<id>`): a lista é por `created_at desc, id desc`. */
export const encodeCursor = (c: Cursor) =>
  Buffer.from(`${c.createdAt.toISOString()}|${c.id}`, 'utf8').toString('base64url');

export function decodeCursor(value: string): Cursor | null {
  const [iso, id, ...rest] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !iso || !id || !UUID.test(id)) return null;
  const createdAt = new Date(iso);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== iso) return null;
  return { createdAt, id };
}

const invalidCursor = () =>
  new BadRequestException({
    error: {
      code: 'VALIDATION_ERROR',
      message: 'Dados inválidos',
      details: [{ path: 'cursor', message: 'Cursor inválido' }],
    },
  });

/** Ordem fixa dos grupos na resposta (a do catálogo), qualquer que seja a do pedido. */
const sortGroups = (groups: readonly string[]) =>
  NOTIFICATION_GROUPS.filter((g) => groups.includes(g)) as NotificationGroup[];

/**
 * Rotas de `/me` das notificações (spec 09, 3.4). RLS de agência (o contexto da requisição tem a
 * agência) e, sempre, o filtro pela pessoa da sessão (NOT-05.1) e pelas sub-contas que ela acessa
 * agora (NOT-01.6).
 */
@Injectable()
export class MyNotificationsService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  /** NOT-05.1, NOT-01.6: só da pessoa, só de sub-conta ativa que ela alcança hoje. */
  private visible(auth: AccessTokenPayload): Prisma.NotificationWhereInput {
    return {
      userId: auth.sub,
      agencyId: auth.agencyId,
      location: {
        agencyId: auth.agencyId,
        status: 'ACTIVE',
        ...(auth.agencyRole === 'MEMBER' && { members: { some: { userId: auth.sub } } }),
      },
    };
  }

  /** NOT-01.2, NOT-01.5: mais recentes primeiro, por cursor; `unread` filtra as não lidas. */
  async list(
    auth: AccessTokenPayload,
    query: NotificationListQueryParsed,
  ): Promise<NotificationListResponse> {
    const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
    if (cursor === null) throw invalidCursor();
    const where: Prisma.NotificationWhereInput = {
      ...this.visible(auth),
      ...(query.unread && { readAt: null }),
      ...(cursor && {
        OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
      }),
    };
    const rows = await this.prisma.db.notification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: {
        id: true,
        kind: true,
        locationId: true,
        data: true,
        readAt: true,
        createdAt: true,
        location: { select: { name: true } },
      },
    });
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(
        (n) =>
          ({
            id: n.id,
            kind: n.kind,
            locationId: n.locationId,
            locationName: n.location.name,
            data: n.data,
            readAt: n.readAt?.toISOString() ?? null,
            createdAt: n.createdAt.toISOString(),
          }) as NotificationDto,
      ),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  }

  /** NOT-01.1, NOT-NF1: índice parcial (`user_id`) onde `read_at IS NULL`. */
  async unreadCount(auth: AccessTokenPayload): Promise<UnreadCountResponse> {
    const count = await this.prisma.db.notification.count({ where: { ...this.visible(auth), readAt: null } });
    return { count };
  }

  /** NOT-01.3, NOT-01.4, NOT-05.1: de outra pessoa (ou de sub-conta sem acesso) → 404. */
  async markRead(auth: AccessTokenPayload, id: string): Promise<void> {
    const where = { ...this.visible(auth), id };
    const { count } = await this.prisma.db.notification.updateMany({
      where: { ...where, readAt: null },
      data: { readAt: new Date() },
    });
    if (count > 0) return;
    // Já lida segue 204; inexistente para a pessoa, 404.
    if (!(await this.prisma.db.notification.findFirst({ where, select: { id: true } }))) {
      throw notificationNotFound();
    }
  }

  /** NOT-01.4: todas as visíveis da pessoa. */
  async markAllRead(auth: AccessTokenPayload): Promise<void> {
    await this.prisma.db.notification.updateMany({
      where: { ...this.visible(auth), readAt: null },
      data: { readAt: new Date() },
    });
  }

  /** NOT-04.1: sem linha, tudo ligado. */
  async preferences(auth: AccessTokenPayload): Promise<NotificationPreferencesDto> {
    const row = await this.prisma.db.notificationPreference.findFirst({
      where: { userId: auth.sub, agencyId: auth.agencyId },
      select: { emailDisabled: true },
    });
    return { emailDisabled: sortGroups(row?.emailDisabled ?? []) };
  }

  /** NOT-04.1; auditoria `user.notification_preferences_updated` (seção 3.6). */
  async updatePreferences(
    auth: AccessTokenPayload,
    body: NotificationPreferencesBodyInput,
  ): Promise<NotificationPreferencesDto> {
    const emailDisabled = sortGroups(body.emailDisabled);
    return this.prisma.tenantTransaction(async (tx) => {
      const before = await tx.notificationPreference.findFirst({
        where: { userId: auth.sub, agencyId: auth.agencyId },
        select: { emailDisabled: true },
      });
      await tx.notificationPreference.upsert({
        where: { userId: auth.sub },
        create: { userId: auth.sub, agencyId: auth.agencyId, emailDisabled },
        update: { emailDisabled },
      });
      await this.audit.record(
        {
          action: 'user.notification_preferences_updated',
          entity: 'user',
          entityId: auth.sub,
          data: {
            before: { emailDisabled: sortGroups(before?.emailDisabled ?? []) },
            after: { emailDisabled },
          },
        },
        tx,
      );
      return { emailDisabled };
    });
  }
}
