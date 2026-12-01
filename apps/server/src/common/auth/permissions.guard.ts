import { can, type Permission } from '@crmsociais/shared';
import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DEFAULT_ERRORS, DomainException } from '../filters/domain-exception.filter';
import { tenantContext } from '../tenant/tenant-context';
import { PERMISSION_METADATA } from './requires.decorator';

/**
 * Aplica a matriz de `packages/shared/permissions.ts` (FND-05.6, FND-05.7). O papel na sub-conta
 * vem do contexto, gravado pelo LocationGuard; sem ele, um MEMBER não passa em permissão de
 * sub-conta (fechado por padrão).
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!permission) return true;
    const { agencyRole, locationRole } = tenantContext.get();
    if (agencyRole && can({ agencyRole, locationRole }, permission)) return true;
    throw new DomainException(DEFAULT_ERRORS[403]!.code, DEFAULT_ERRORS[403]!.message, HttpStatus.FORBIDDEN);
  }
}
