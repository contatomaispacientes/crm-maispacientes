import {
  type OAuthStartInput,
  OAuthStartSchema,
  type OAuthStartResult,
  type ProviderAvailability,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { OAuthFlowService } from './oauth-flow.service';

const uuid = new ZodValidationPipe(UuidSchema);

@ApiTags('social-accounts')
@ApiBearerAuth()
@Controller('locations/:locationId')
export class AccountsController {
  constructor(private readonly flow: OAuthFlowService) {}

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
}
