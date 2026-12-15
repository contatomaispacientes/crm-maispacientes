import {
  type PostDetail,
  SeriesEndBody,
  type SeriesEndInput,
  SeriesUpdateBody,
  type SeriesUpdateInput,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { SeriesService } from './series.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Séries de repetição (spec 06, seção 3.4; LOP-03.2–03.4, LOP-05.1–05.3). Série de outra sub-conta
 * responde 404 `SERIES_NOT_FOUND`; ocorrência que não é da série, 404 `POST_NOT_FOUND`. As duas
 * rotas devolvem a ocorrência de partida.
 */
@ApiTags('posts')
@ApiBearerAuth()
@Controller('locations/:locationId/series')
export class SeriesController {
  constructor(private readonly series: SeriesService) {}

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Put(':seriesId')
  @ApiOperation({ summary: 'Esta e as próximas: o conteúdo da ocorrência vale para as seguintes' })
  update(
    @Param('locationId', uuid) locationId: string,
    @Param('seriesId', uuid) seriesId: string,
    @Body(new ZodValidationPipe(SeriesUpdateBody)) body: SeriesUpdateInput,
  ): Promise<PostDetail> {
    return this.series.update(locationId, seriesId, body.fromPostId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':seriesId/end')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Encerrar a repetição a partir da ocorrência' })
  end(
    @Param('locationId', uuid) locationId: string,
    @Param('seriesId', uuid) seriesId: string,
    @Body(new ZodValidationPipe(SeriesEndBody)) body: SeriesEndInput,
  ): Promise<PostDetail> {
    return this.series.end(locationId, seriesId, body.fromPostId);
  }
}
