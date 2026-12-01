import { type AuditLogDto, type AuditQuery, AuditQuerySchema, type Paginated } from '@crmsociais/shared';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuditService } from './audit.service';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Requires('AUDIT_VIEW')
  @Get()
  @ApiOperation({ summary: 'Consultar a auditoria (sub-conta, usuário, ação e período)' })
  list(
    @CurrentAuth() auth: AccessTokenPayload,
    @Query(new ZodValidationPipe(AuditQuerySchema)) query: AuditQuery,
  ): Promise<Paginated<AuditLogDto>> {
    return this.audit.list(auth.agencyId, query);
  }
}
