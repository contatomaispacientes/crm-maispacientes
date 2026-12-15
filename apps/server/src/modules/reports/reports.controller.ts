import {
  ReportMonthlyQuery,
  type ReportMonthlyQueryInput,
  ReportSendBody,
  type ReportSendInput,
  ReportSettingsBody,
  type ReportSettingsInput,
  type ReportSettingsResponse,
  UuidSchema,
} from '@crmsociais/shared';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { ReportSettingsService } from './report-settings.service';
import { ReportsService } from './reports.service';

const uuid = new ZodValidationPipe(UuidSchema);

/** Relatório mensal em PDF e "Enviar agora" (spec 07, seções 3.5 e 3.6). */
@ApiTags('reports')
@ApiBearerAuth()
@Controller('locations/:locationId/reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly settings: ReportSettingsService,
  ) {}

  /** REL-03.1–03.4 */
  @Requires('METRICS_VIEW')
  @RateLimit('reports')
  @Get('monthly')
  @ApiOperation({ summary: 'Relatório de um mês em PDF (mês corrente ou um dos 12 anteriores)' })
  async monthly(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(ReportMonthlyQuery)) query: ReportMonthlyQueryInput,
  ): Promise<StreamableFile> {
    const report = await this.reports.build(locationId, query.month);
    return new StreamableFile(report.pdf, {
      type: 'application/pdf',
      disposition: `attachment; filename="${report.fileName}"`,
      length: report.pdf.length,
    });
  }

  /** REL-04.4 */
  @Requires('REPORTS_MANAGE')
  @RateLimit('reports')
  @Post('monthly/send')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Enviar agora o relatório de um mês aos destinos configurados' })
  send(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(ReportSendBody)) body: ReportSendInput,
  ): Promise<{ deliveryId: string }> {
    return this.settings.sendNow(locationId, body.month);
  }
}

/** Configurações do envio mensal (REL-04.1, REL-04.5). */
@ApiTags('reports')
@ApiBearerAuth()
@Controller('locations/:locationId/report-settings')
export class ReportSettingsController {
  constructor(private readonly settings: ReportSettingsService) {}

  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get()
  @ApiOperation({ summary: 'Envio mensal: ligado, destinos e o último envio' })
  get(@Param('locationId', uuid) locationId: string): Promise<ReportSettingsResponse> {
    return this.settings.get(locationId);
  }

  @Requires('REPORTS_MANAGE')
  @RateLimit('posts_write')
  @Put()
  @ApiOperation({ summary: 'Ligar ou desligar o envio mensal e definir de 1 a 5 e-mails' })
  update(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(ReportSettingsBody)) body: ReportSettingsInput,
  ): Promise<ReportSettingsResponse> {
    return this.settings.update(locationId, body);
  }
}
