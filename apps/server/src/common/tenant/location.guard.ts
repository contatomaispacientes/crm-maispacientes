import { effectiveLocationRole, UuidSchema } from '@crmsociais/shared';
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import type { AuthenticatedRequest } from '../auth/access-token';
import { ALLOW_ARCHIVED_METADATA } from './allow-archived.decorator';
import { locationArchived, locationNotFound } from './location.errors';
import { tenantContext } from './tenant-context';

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Toda rota com `:locationId` passa por aqui (FND-06.1, FND-06.2): confere o acesso, e só então
 * grava a sub-conta e o papel efetivo no contexto, de onde o RLS e o PermissionsGuard leem. Roda
 * antes do PermissionsGuard: quem não alcança a sub-conta recebe 404, não 403.
 */
@Injectable()
export class LocationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: AppPrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const param = (request.params as Record<string, unknown>).locationId;
    if (param === undefined) return true;

    const parsed = UuidSchema.safeParse(param);
    const { auth } = request;
    if (!parsed.success || !auth) throw locationNotFound();
    const locationId = parsed.data.toLowerCase();

    // O contexto ainda só tem a agência: o RLS já esconde as sub-contas das outras.
    const location = await this.prisma.db.location.findFirst({
      where: { id: locationId, agencyId: auth.agencyId },
      select: { status: true, members: { where: { userId: auth.sub }, select: { role: true } } },
    });
    if (!location) throw locationNotFound();
    const locationRole = effectiveLocationRole(auth.agencyRole, location.members[0]?.role);
    if (!locationRole) throw locationNotFound();

    if (
      location.status === 'ARCHIVED' &&
      !READ_METHODS.has(request.method) &&
      !this.allowsArchived(context)
    ) {
      throw locationArchived();
    }
    tenantContext.set({ locationId, locationRole });
    return true;
  }

  private allowsArchived(context: ExecutionContext): boolean {
    return !!this.reflector.getAllAndOverride<boolean>(ALLOW_ARCHIVED_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
  }
}
