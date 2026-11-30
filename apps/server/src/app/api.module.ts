import { Module } from '@nestjs/common';
import { NotFoundFallback } from '../common/http/not-found.fallback';
import { HealthModule } from '../modules/health/health.module';
import { CoreModule } from './core.module';

/** Processo `api` (ADR-005): REST em /api/v1. */
@Module({
  imports: [CoreModule, HealthModule],
  providers: [NotFoundFallback],
})
export class ApiModule {}
