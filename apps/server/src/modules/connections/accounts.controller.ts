import {
  type DisconnectPreview,
  type GrantCandidates,
  type GrantConfirmInput,
  GrantConfirmSchema,
  type IntegrationStatus,
  type OAuthStartInput,
  OAuthStartSchema,
  type OAuthStartResult,
  type ProviderAvailability,
  type ReconnectInput,
  ReconnectSchema,
  type SocialAccountDto,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { AccountsService } from './accounts.service';
import { OAuthFlowService } from './oauth-flow.service';
import { SelectionService } from './selection.service';

const uuid = new ZodValidationPipe(UuidSchema);
const actor = (auth: AccessTokenPayload) => ({ userId: auth.sub, agencyRole: auth.agencyRole });

@ApiTags('social-accounts')
@ApiBearerAuth()
@Controller('locations/:locationId')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly flow: OAuthFlowService,
    private readonly selection: SelectionService,
  ) {}

  @Requires('SOCIAL_ACCOUNTS_VIEW')
  @Get('social-accounts')
  @ApiOperation({ summary: 'Contas da sub-conta, inclusive as desconectadas' })
  list(@Param('locationId', uuid) locationId: string): Promise<SocialAccountDto[]> {
    return this.accounts.list(locationId);
  }

  @Requires('SOCIAL_ACCOUNTS_VIEW')
  @Get('integration-status')
  @ApiOperation({ summary: 'Contagem por status e contas que precisam de ação' })
  integrationStatus(@Param('locationId', uuid) locationId: string): Promise<IntegrationStatus> {
    return this.accounts.integrationStatus(locationId);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Get('social-providers')
  @ApiOperation({ summary: 'Redes que o ambiente consegue conectar' })
  providers(@Param('locationId', uuid) _locationId: string): ProviderAvailability[] {
    return this.flow.availability();
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @RateLimit('oauth')
  @Post('social-oauth/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Começar a conexão: devolve a URL de consentimento da rede' })
  start(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(OAuthStartSchema)) body: OAuthStartInput,
  ): Promise<OAuthStartResult> {
    return this.flow.start(locationId, auth.sub, body.provider);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @RateLimit('oauth')
  @Post('social-accounts/:accountId/reconnect')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reconectar uma conta: devolve a URL de consentimento da rede' })
  reconnect(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('accountId', uuid) accountId: string,
    @Body(new ZodValidationPipe(ReconnectSchema)) body: ReconnectInput,
  ): Promise<OAuthStartResult> {
    return this.flow.reconnect(locationId, auth.sub, accountId, body.provider);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Get('social-accounts/:accountId/disconnect-preview')
  @ApiOperation({ summary: 'Quantos posts agendados ficarão retidos se a conta for desconectada' })
  disconnectPreview(
    @Param('locationId', uuid) locationId: string,
    @Param('accountId', uuid) accountId: string,
  ): Promise<DisconnectPreview> {
    return this.accounts.disconnectPreview(locationId, accountId);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Post('social-accounts/:accountId/disconnect')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Desconectar a conta, mantendo posts e métricas' })
  disconnect(
    @Param('locationId', uuid) locationId: string,
    @Param('accountId', uuid) accountId: string,
  ): Promise<SocialAccountDto> {
    return this.accounts.disconnect(locationId, accountId);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @RateLimit('oauth')
  @Get('social-grants/:grantId/candidates')
  @ApiOperation({ summary: 'Contas disponíveis no acesso autorizado, para a seleção' })
  candidates(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('grantId', uuid) grantId: string,
  ): Promise<GrantCandidates> {
    return this.selection.candidates(locationId, actor(auth), grantId);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Post('social-grants/:grantId/confirm')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Confirmar a seleção: cria as contas escolhidas' })
  confirm(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('grantId', uuid) grantId: string,
    @Body(new ZodValidationPipe(GrantConfirmSchema)) body: GrantConfirmInput,
  ): Promise<SocialAccountDto[]> {
    return this.selection.confirm(locationId, actor(auth), grantId, body.externalIds);
  }

  @Requires('SOCIAL_ACCOUNTS_MANAGE')
  @Delete('social-grants/:grantId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Cancelar a seleção e descartar o acesso pendente' })
  cancel(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('grantId', uuid) grantId: string,
  ): Promise<void> {
    return this.selection.cancel(locationId, actor(auth), grantId);
  }
}
