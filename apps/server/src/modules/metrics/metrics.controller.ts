import {
  MetricsBreakdownQuery,
  type MetricsBreakdownQueryInput,
  type MetricsBreakdownResponse,
  MetricsExportQuery,
  type MetricsExportQueryInput,
  type MetricsDailyResponse,
  MetricsFilter,
  type MetricsFilterInput,
  type MetricsOverviewResponse,
  MetricsPostsQuery,
  type MetricsPostsQueryInput,
  type MetricsPostsResponse,
  UuidSchema,
} from '@crmsociais/shared';
import { Controller, Get, Param, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { metricsCsv, metricsCsvFileName } from './metrics-csv';
import { MetricsService } from './metrics.service';

const uuid = new ZodValidationPipe(UuidSchema);
const filter = new ZodValidationPipe(MetricsFilter);

/** Estatísticas da sub-conta (spec 04, seção 4.6): só leitura do que já foi coletado (MET-07.2). */
@ApiTags('metrics')
@ApiBearerAuth()
@Controller('locations/:locationId/metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get('overview')
  @ApiOperation({ summary: 'KPIs do período com comparação ao anterior e frescor das contas' })
  overview(
    @Param('locationId', uuid) locationId: string,
    @Query(filter) query: MetricsFilterInput,
  ): Promise<MetricsOverviewResponse> {
    return this.metrics.overview(locationId, query);
  }

  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get('daily')
  @ApiOperation({ summary: 'Série diária: publicações, engajamento, seguidores e alcance da conta' })
  daily(
    @Param('locationId', uuid) locationId: string,
    @Query(filter) query: MetricsFilterInput,
  ): Promise<MetricsDailyResponse> {
    return this.metrics.daily(locationId, query);
  }

  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get('posts')
  @ApiOperation({ summary: 'Tabela de posts publicados com métricas, total e ranking' })
  posts(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(MetricsPostsQuery)) query: MetricsPostsQueryInput,
  ): Promise<MetricsPostsResponse> {
    return this.metrics.posts(locationId, query);
  }

  /** CAT-05.2, CAT-05.3: "Desempenho por" categoria, tag, origem ou formato, da mesma base dos KPIs. */
  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get('breakdown')
  @ApiOperation({ summary: 'Desempenho por categoria, tag, origem ou formato no período' })
  breakdown(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(MetricsBreakdownQuery)) query: MetricsBreakdownQueryInput,
  ): Promise<MetricsBreakdownResponse> {
    return this.metrics.breakdown(locationId, query);
  }

  /**
   * REL-02.1–02.5: CSV da tabela de posts com os mesmos filtros, sem paginação. O conteúdo nunca
   * vai para o log (só o tamanho, pelo log de acesso).
   */
  @Requires('METRICS_VIEW')
  @RateLimit('exports')
  @Get('posts.csv')
  @ApiOperation({ summary: 'Exporta a tabela de posts do período em CSV (Excel pt-BR)' })
  async exportPosts(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(MetricsExportQuery)) query: MetricsExportQueryInput,
  ): Promise<StreamableFile> {
    const data = await this.metrics.exportRows(locationId, query);
    const fileName = metricsCsvFileName(data.locationName, query.from, query.to);
    return new StreamableFile(Buffer.from(metricsCsv(data), 'utf8'), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${fileName}"`,
    });
  }
}
