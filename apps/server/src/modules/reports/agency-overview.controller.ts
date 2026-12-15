import {
  AgencyOverviewQuery,
  type AgencyOverviewQueryInput,
  type AgencyOverviewResponse,
} from '@crmsociais/shared';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { AgencyOverviewService } from './agency-overview.service';

/**
 * Visão da agência (spec 07, seção 3.3). Sem `:locationId`: só exige sessão; o acesso a cada
 * sub-conta (e o `METRICS_VIEW` do MEMBER) é aplicado pelo service (REL-05.1).
 */
@ApiTags('reports')
@ApiBearerAuth()
@Controller('agency/overview')
export class AgencyOverviewController {
  constructor(private readonly service: AgencyOverviewService) {}

  @RateLimit('agency_overview')
  @Get()
  @ApiOperation({ summary: 'KPIs e alertas de todas as sub-contas que o usuário acessa' })
  overview(
    @CurrentAuth() auth: AccessTokenPayload,
    @Query(new ZodValidationPipe(AgencyOverviewQuery)) query: AgencyOverviewQueryInput,
  ): Promise<AgencyOverviewResponse> {
    return this.service.overview(auth, query);
  }
}
