import {
  type HistoryImportBatchResult,
  type HistoryImportList,
  type HistoryImportView,
  StartHistoryImportBody,
  type StartHistoryImportInput,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { HistoryImportsService } from './history-imports.service';

const uuid = new ZodValidationPipe(UuidSchema);
const startBody = new ZodValidationPipe(StartHistoryImportBody);

/** Importação do histórico das redes na sub-conta (spec 15, seção 4.2). */
@ApiTags('history-imports')
@ApiBearerAuth()
@Controller('locations/:locationId')
export class HistoryImportsController {
  constructor(private readonly service: HistoryImportsService) {}

  @Requires('HISTORY_IMPORT')
  @RateLimit('history_import')
  @Post('social-accounts/:accountId/history-imports')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Importar o histórico de uma conta (posts e série diária)' })
  start(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('accountId', uuid) accountId: string,
    @Body(startBody) body: StartHistoryImportInput,
  ): Promise<HistoryImportView> {
    return this.service.start(locationId, auth.sub, accountId, body.months);
  }

  @Requires('HISTORY_IMPORT')
  @RateLimit('history_import')
  @Post('history-imports')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Importar o histórico de todas as contas conectadas da sub-conta' })
  startAll(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(startBody) body: StartHistoryImportInput,
  ): Promise<HistoryImportBatchResult> {
    return this.service.startAll(locationId, auth.sub, body.months);
  }

  @Requires('METRICS_VIEW')
  @RateLimit('metrics_read')
  @Get('history-imports')
  @ApiOperation({ summary: 'A última importação de cada conta' })
  list(@Param('locationId', uuid) locationId: string): Promise<HistoryImportList> {
    return this.service.list(locationId);
  }

  @Requires('HISTORY_IMPORT')
  @RateLimit('history_import')
  @Post('history-imports/:importId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Cancelar a importação antes da próxima página' })
  cancel(
    @Param('locationId', uuid) locationId: string,
    @Param('importId', uuid) importId: string,
  ): Promise<void> {
    return this.service.cancel(locationId, importId);
  }
}

/** "Importar histórico de todas as sub-contas" (HIS-01.2): OWNER e ADMIN; conta 1 no limite. */
@ApiTags('history-imports')
@ApiBearerAuth()
@Controller('agency/history-imports')
export class AgencyHistoryImportsController {
  constructor(private readonly service: HistoryImportsService) {}

  @Requires('LOCATIONS_MANAGE')
  @RateLimit('history_import')
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Importar o histórico de todas as sub-contas ativas da agência' })
  start(
    @CurrentAuth() auth: AccessTokenPayload,
    @Body(startBody) body: StartHistoryImportInput,
  ): Promise<HistoryImportBatchResult> {
    return this.service.startAgency(auth, body.months);
  }
}
