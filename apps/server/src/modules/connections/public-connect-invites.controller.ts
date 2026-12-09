import {
  type ConnectInviteTokenInput,
  ConnectInviteTokenSchema,
  type GrantCandidates,
  type OAuthStartResult,
  type PublicConnectedAccount,
  type PublicGrantConfirmInput,
  PublicGrantConfirmSchema,
  type PublicInvite,
  type PublicOAuthStartInput,
  PublicOAuthStartSchema,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { ConnectInvitesService } from './connect-invites.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Página pública do convite (CON-10). O token vai no corpo, nunca na URL: não fica em log de
 * acesso nem no `Referer`. Limite `connect_invite` por IP em todas (CON-NF3).
 */
@ApiTags('connect-invites (público)')
@Controller('connect-invites')
export class PublicConnectInvitesController {
  constructor(private readonly invites: ConnectInvitesService) {}

  @Public()
  @RateLimit('connect_invite')
  @Post('inspect')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Conferir o convite: agência, cliente, redes e provedores' })
  inspect(
    @Body(new ZodValidationPipe(ConnectInviteTokenSchema)) body: ConnectInviteTokenInput,
  ): Promise<PublicInvite> {
    return this.invites.inspect(body.token);
  }

  @Public()
  @RateLimit('connect_invite', 'oauth')
  @Post('oauth/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Começar a conexão pelo convite: devolve a URL de consentimento' })
  start(
    @Body(new ZodValidationPipe(PublicOAuthStartSchema)) body: PublicOAuthStartInput,
  ): Promise<OAuthStartResult> {
    return this.invites.startOAuth(body.token, body.provider);
  }

  @Public()
  @RateLimit('connect_invite')
  @Post('grants/:grantId/candidates')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Contas do acesso autorizado pelo convite, para a seleção' })
  candidates(
    @Param('grantId', uuid) grantId: string,
    @Body(new ZodValidationPipe(ConnectInviteTokenSchema)) body: ConnectInviteTokenInput,
  ): Promise<GrantCandidates> {
    return this.invites.candidates(body.token, grantId);
  }

  @Public()
  @RateLimit('connect_invite')
  @Post('grants/:grantId/confirm')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Confirmar a seleção pelo convite' })
  confirm(
    @Param('grantId', uuid) grantId: string,
    @Body(new ZodValidationPipe(PublicGrantConfirmSchema)) body: PublicGrantConfirmInput,
  ): Promise<PublicConnectedAccount[]> {
    return this.invites.confirm(body.token, grantId, body.externalIds);
  }
}
