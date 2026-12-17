import {
  GoalsBody,
  type GoalsInput,
  GoalsProgressQuery,
  type GoalsProgressQueryInput,
  type GoalsProgressResponse,
  type GoalsResponse,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { GoalsProgressService } from './goals-progress.service';
import { GoalsService } from './goals.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Metas do mês e ajustes dos alertas (spec 13, seção 3.4; MTA-04.1): ler exige `METRICS_VIEW`;
 * mudar, `REPORTS_MANAGE`.
 */
@ApiTags('goals')
@ApiBearerAuth()
@Controller('locations/:locationId/goals')
export class GoalsController {
  constructor(
    private readonly goals: GoalsService,
    private readonly progress: GoalsProgressService,
  ) {}

  /** MTA-01.1, MTA-03.5 */
  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get()
  @ApiOperation({ summary: 'Metas do mês e ajustes dos alertas (padrões quando nada foi gravado)' })
  get(@Param('locationId', uuid) locationId: string): Promise<GoalsResponse> {
    return this.goals.get(locationId);
  }

  /** MTA-01.1, MTA-01.3, MTA-03.5 */
  @Requires('REPORTS_MANAGE')
  @RateLimit('posts_write')
  @Put()
  @ApiOperation({ summary: 'Substituir as metas do mês e gravar os ajustes dos alertas' })
  update(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(GoalsBody)) body: GoalsInput,
  ): Promise<GoalsResponse> {
    return this.goals.update(locationId, body);
  }

  /** MTA-01.2, MTA-02.1 */
  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get('progress')
  @ApiOperation({ summary: 'Progresso das metas no mês corrente ou num dos 12 anteriores' })
  getProgress(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(GoalsProgressQuery)) query: GoalsProgressQueryInput,
  ): Promise<GoalsProgressResponse> {
    return this.progress.progress(locationId, query.month);
  }
}
