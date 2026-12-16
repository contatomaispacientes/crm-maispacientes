import type {
  ApprovalMode,
  LocationCreateInput,
  LocationDto,
  LocationListQuery,
  LocationStatus,
  LocationUpdateInput,
  Paginated,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { escapeLike } from '../../common/db/escape-like';
import { locationNotFound } from '../../common/tenant/location.errors';
import { type Location, Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { locationNameTaken } from './tenancy.errors';

/** Avisado depois do commit quando o fuso de uma sub-conta muda. */
export type TimezoneChangedListener = (change: { agencyId: string; locationId: string }) => Promise<void>;

/** Sub-contas (FND-04). O acesso a uma sub-conta específica é conferido pelo LocationGuard. */
@Injectable()
export class LocationsService {
  private readonly logger = new Logger(LocationsService.name);
  private readonly timezoneListeners: TimezoneChangedListener[] = [];

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Quem depende do fuso se registra aqui (as filas evergreen replanejam, FIL-03.6), sem este módulo
   * depender delas.
   */
  onTimezoneChanged(listener: TimezoneChangedListener): void {
    this.timezoneListeners.push(listener);
  }

  /** FND-04.5. Sem `status`, só as ativas: a arquivada não aparece no seletor (FND-04.4). */
  async list(
    auth: AccessTokenPayload,
    { page, pageSize, search, status = 'ACTIVE' }: LocationListQuery,
  ): Promise<Paginated<LocationDto>> {
    const where: Prisma.LocationWhereInput = {
      agencyId: auth.agencyId,
      status,
      ...(search && { name: { contains: escapeLike(search), mode: 'insensitive' } }),
      ...(auth.agencyRole === 'MEMBER' && { members: { some: { userId: auth.sub } } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.location.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.location.count({ where }),
    ]);
    return { items: rows.map(toLocationDto), page, pageSize, total };
  }

  async get(id: string): Promise<LocationDto> {
    const location = await this.prisma.db.location.findUnique({ where: { id } });
    if (!location) throw locationNotFound();
    return toLocationDto(location);
  }

  /** A sub-conta com o modo de aprovação (spec 08, APR-01.1), para `GET /locations/:id`. */
  async getDetail(id: string): Promise<LocationDto & { approvalMode: ApprovalMode }> {
    const location = await this.prisma.db.location.findUnique({ where: { id } });
    if (!location) throw locationNotFound();
    return { ...toLocationDto(location), approvalMode: location.approvalMode };
  }

  async create(agencyId: string, input: LocationCreateInput): Promise<LocationDto> {
    const location = await this.prisma
      .tenantTransaction(async (tx) => {
        const created = await tx.location.create({ data: { ...input, agencyId } });
        await this.audit.record(
          {
            action: 'location.created',
            entity: 'location',
            entityId: created.id,
            locationId: created.id,
            data: { name: created.name, timezone: created.timezone },
          },
          tx,
        );
        return created;
      })
      .catch(rethrowNameTaken);
    return toLocationDto(location);
  }

  /** Nome e fuso. Repetir os mesmos valores não grava nada. Fuso novo avisa depois do commit. */
  async update(id: string, input: LocationUpdateInput): Promise<LocationDto> {
    let moved: { agencyId: string; locationId: string } | undefined;
    const dto = await this.change(id, async (tx, current) => {
      const before = { name: current.name, timezone: current.timezone };
      const after = { name: input.name ?? current.name, timezone: input.timezone ?? current.timezone };
      if (after.name === before.name && after.timezone === before.timezone) return current;
      if (after.timezone !== before.timezone) moved = { agencyId: current.agencyId, locationId: id };

      const updated = await tx.location.update({ where: { id }, data: after });
      await this.audit.record(
        { action: 'location.updated', entity: 'location', entityId: id, data: { before, after } },
        tx,
      );
      return updated;
    });
    if (moved) {
      for (const listener of this.timezoneListeners) {
        try {
          await listener(moved);
        } catch (error) {
          this.logger.warn({ locationId: id, err: (error as Error).name }, 'aviso de fuso falhou');
        }
      }
    }
    return dto;
  }

  /** Arquivar esconde; os dados ficam (FND-04.4). Repetir não faz nada. */
  setStatus(id: string, status: LocationStatus): Promise<LocationDto> {
    return this.change(id, async (tx, current) => {
      if (current.status === status) return current;
      const updated = await tx.location.update({ where: { id }, data: { status } });
      await this.audit.record(
        {
          action: status === 'ARCHIVED' ? 'location.archived' : 'location.unarchived',
          entity: 'location',
          entityId: id,
        },
        tx,
      );
      return updated;
    });
  }

  /** Trava a linha antes de ler, para o "antes" da auditoria ser o que estava mesmo lá. */
  private async change(
    id: string,
    work: (tx: TenantTx, current: Location) => Promise<Location>,
  ): Promise<LocationDto> {
    const location = await this.prisma
      .tenantTransaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM locations WHERE id = ${id}::uuid FOR UPDATE`;
        const current = await tx.location.findUnique({ where: { id } });
        if (!current) throw locationNotFound();
        return work(tx, current);
      })
      .catch(rethrowNameTaken);
    return toLocationDto(location);
  }
}

/**
 * A única restrição única que uma escrita aqui pode violar é o índice parcial do nome entre as
 * ativas; é o banco que decide, inclusive entre requisições simultâneas.
 */
function rethrowNameTaken(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw locationNameTaken();
  }
  throw error;
}

function toLocationDto({ id, name, timezone, status, createdAt }: Location): LocationDto {
  return { id, name, timezone, status, createdAt: createdAt.toISOString() };
}
