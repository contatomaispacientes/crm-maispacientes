import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/auth/public.decorator';
import { HealthService } from './health.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** FND-12.2: 200 com banco e Redis no ar; 503 se algum falhar. Rota pública (FND-02.6). */
  @Public()
  @Get()
  @ApiOperation({ summary: 'Saúde do banco e do Redis' })
  async check(@Res({ passthrough: true }) res: Response) {
    const report = await this.health.check();
    res.status(report.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }

  @Public()
  @Get('scheduler')
  @ApiOperation({ summary: 'Último ciclo do scheduler' })
  async scheduler(@Res({ passthrough: true }) res: Response) {
    const report = await this.health.checkScheduler();
    res.status(report.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }

  /** Heartbeat do worker (processo sem porta): 503 sem batimento nos últimos 2 min. */
  @Public()
  @Get('worker')
  @ApiOperation({ summary: 'Último batimento do worker' })
  async worker(@Res({ passthrough: true }) res: Response) {
    const report = await this.health.checkWorker();
    res.status(report.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }
}
