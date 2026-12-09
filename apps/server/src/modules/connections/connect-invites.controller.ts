import {
  type ConnectInviteCreateInput,
  ConnectInviteCreateSchema,
  type ConnectInviteCreated,
  type ConnectInviteDto,
  type ConnectInviteListQuery,
  ConnectInviteListQuerySchema,
  type Paginated,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ConnectInvitesService } from './connect-invites.service';

const uuid = new ZodValidationPipe(UuidSchema);

@ApiTags('connect-invites')
@ApiBearerAuth()
@Controller('locations/:locationId/connect-invites')
export class ConnectInvitesController {
  constructor(private readonly invites: ConnectInvitesService) {}

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Get()
  @ApiOperation({ summary: 'Convites da sub-conta, com estado e contas conectadas' })
  list(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(ConnectInviteListQuerySchema)) query: ConnectInviteListQuery,
  ): Promise<Paginated<ConnectInviteDto>> {
    return this.invites.list(locationId, query);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Criar convite: o link só aparece nesta resposta' })
  create(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(ConnectInviteCreateSchema)) body: ConnectInviteCreateInput,
  ): Promise<ConnectInviteCreated> {
    return this.invites.create(locationId, auth.sub, body);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Post(':inviteId/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revogar o convite na hora (idempotente)' })
  revoke(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('inviteId', uuid) inviteId: string,
  ): Promise<ConnectInviteDto> {
    return this.invites.revoke(locationId, auth.sub, inviteId);
  }
}
