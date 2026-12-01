import { Module } from '@nestjs/common';
import { NotFoundFallback } from '../common/http/not-found.fallback';
import { ThrottlingModule } from '../common/throttling/throttling.module';
import { HealthModule } from '../modules/health/health.module';
import { CoreModule } from './core.module';

/** Processo `api` (ADR-005): REST em /api/v1. */
@Module({
  imports: [CoreModule, ThrottlingModule, HealthModule],
  providers: [NotFoundFallback],
})
export class ApiModule {}
