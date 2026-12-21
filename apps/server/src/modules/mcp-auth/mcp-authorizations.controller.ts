import { type McpAuthorizationDto, UuidSchema } from '@crmsociais/shared';
import { Controller, Delete, Get, HttpCode, HttpStatus, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { McpAuthorizationsService } from './mcp-authorizations.service';

/** Agência → Integrações: conexões do Claude (MCP-01.7), só OWNER e ADMIN. */
@ApiTags('mcp')
@ApiBearerAuth()
@Controller('mcp-authorizations')
export class McpAuthorizationsController {
  constructor(private readonly authorizations: McpAuthorizationsService) {}

  @Requires('USERS_MANAGE')
  @Get()
  @ApiOperation({ summary: 'Conexões do Claude ativas na agência' })
  async list(@CurrentAuth() auth: AccessTokenPayload): Promise<{ items: McpAuthorizationDto[] }> {
    return { items: await this.authorizations.list(auth.agencyId) };
  }

  @Requires('USERS_MANAGE')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revogar uma conexão do Claude (os tokens dela param na hora)' })
  revoke(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('id', new ZodValidationPipe(UuidSchema)) id: string,
  ): Promise<void> {
    return this.authorizations.revoke(auth, id);
  }
}
