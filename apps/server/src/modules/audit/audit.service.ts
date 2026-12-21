import {
  type AuditAction,
  type AuditLogDto,
  type AuditQuery,
  AUDIT_TIMEZONE,
  type Paginated,
  startOfDayInTimeZone,
} from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import { hmacHex } from '../../common/security/hmac';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { redactForAudit } from './redact';

export interface AuditEntry {
  action: AuditAction;
  entity: string;
  entityId?: string | null;
  /** Só para a ação que cria a sub-conta, quando ela ainda não está no contexto. */
  locationId?: string;
  /** Antes/depois ou o motivo. Passa por `redactForAudit` de qualquer forma. */
  data?: Record<string, unknown>;
  /** Transição feita pelo sistema (AGE-12.2): sem usuário nem IP, mesmo dentro de uma requisição. */
  system?: boolean;
}

/** Auditoria (FND-10). Agência, sub-conta, usuário e IP vêm do contexto da requisição ou do job. */
@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Com `tx`, grava na mesma transação da ação. A agência precisa estar no contexto antes de a
   * transação abrir: é ela que o RLS confere.
   */
  async record(entry: AuditEntry, tx?: TenantTx): Promise<void> {
    const { action, entity, entityId, data, system } = entry;
    const context = tenantContext.get();
    const { agencyId } = context;
    const { userId, ip } = system ? {} : context;
    const locationId = entry.locationId ?? context.locationId;
    if (!agencyId) throw new Error(`auditoria sem agência no contexto: ${action}`);
    // MCP-03.8: o que o conector faz fica marcado "via Claude", com a autorização usada.
    const via =
      !system && context.mcpAuthorizationId
        ? { via: 'mcp', mcpAuthorizationId: context.mcpAuthorizationId }
        : undefined;
    const merged = via ? { ...data, ...via } : data;
    const row = {
      agencyId,
      locationId: locationId ?? null,
      userId: userId ?? null,
      action,
      entity,
      entityId: entityId ?? null,
      data: merged ? (redactForAudit(merged) as Prisma.InputJsonObject) : undefined,
      // FND-10.3: o IP nunca fica em claro. O prefixo separa este HMAC dos outros usos da chave.
      ipHash: ip ? hmacHex(`ip:${ip}`, this.env.HASH_SECRET) : null,
    };
    if (tx) await tx.auditLog.create({ data: row });
    else await this.prisma.db.auditLog.create({ data: row });
  }

  /** FND-10.2. O RLS já limita à agência; o filtro explícito é a segunda barreira. */
  async list(agencyId: string, query: AuditQuery): Promise<Paginated<AuditLogDto>> {
    const { page, pageSize, locationId, userId, action, from, to } = query;
    const where: Prisma.AuditLogWhereInput = { agencyId, locationId, userId, action };
    if (from || to) {
      where.createdAt = {
        ...(from && { gte: startOfDayInTimeZone(from, AUDIT_TIMEZONE) }),
        // `to` é inclusivo: vale até o começo do dia seguinte.
        ...(to && { lt: startOfDayInTimeZone(to, AUDIT_TIMEZONE, 1) }),
      };
    }
    const [rows, total] = await Promise.all([
      this.prisma.db.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.auditLog.count({ where }),
    ]);
    const names = await this.userNames(
      agencyId,
      rows.flatMap((row) => row.userId ?? []),
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        action: row.action,
        entity: row.entity,
        entityId: row.entityId,
        locationId: row.locationId,
        userId: row.userId,
        userName: (row.userId && names.get(row.userId)) || null,
        data: row.data,
        createdAt: row.createdAt.toISOString(),
      })),
      page,
      pageSize,
      total,
    };
  }

  /** `users` não tem RLS (classe Sistema): daqui só saem id e nome, sempre filtrados pela agência. */
  private async userNames(agencyId: string, ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const users = await this.prisma.db.user.findMany({
      where: { agencyId, id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(users.map((user) => [user.id, user.name]));
  }
}
