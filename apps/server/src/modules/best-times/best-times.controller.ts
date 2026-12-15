import {
  BestTimesQuery,
  type BestTimesQueryInput,
  type BestTimesResponse,
  UuidSchema,
} from '@crmsociais/shared';
import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { BestTimesService } from './best-times.service';

/** Sugestão de horários do modal de agendar (spec 06, seção 3.3). */
@ApiTags('best-times')
@ApiBearerAuth()
@Controller('locations/:locationId/best-times')
export class BestTimesController {
  constructor(private readonly bestTimes: BestTimesService) {}

  /** LOP-01.3, LOP-01.4, LOP-05.1, LOP-05.3 */
  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get()
  @ApiOperation({ summary: 'Até 3 melhores horários livres dos próximos 7 dias para as contas' })
  suggest(
    @Param('locationId', new ZodValidationPipe(UuidSchema)) locationId: string,
    @Query(new ZodValidationPipe(BestTimesQuery)) query: BestTimesQueryInput,
  ): Promise<BestTimesResponse> {
    return this.bestTimes.suggest(locationId, query.accountIds);
  }
}
