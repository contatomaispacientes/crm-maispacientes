import { Controller, Get, Param, Query, Redirect } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { OAuthFlowService } from './oauth-flow.service';

/**
 * Retorno das redes (CON-01.2, CON-11.2). Público, e sempre 302 para `/conexao/retorno`: os
 * parâmetros são de terceiros e o serviço os valida, então nada aqui responde JSON.
 */
@ApiTags('oauth')
@Controller('oauth')
export class OAuthCallbackController {
  constructor(private readonly flow: OAuthFlowService) {}

  @Public()
  @RateLimit('oauth')
  @Get(':provider/callback')
  @Redirect()
  @ApiOperation({ summary: 'Retorno do consentimento da rede (redireciona ao app)' })
  async callback(
    @Param('provider') provider: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ url: string; statusCode: number }> {
    return { url: await this.flow.callback(provider, query), statusCode: 302 };
  }
}
