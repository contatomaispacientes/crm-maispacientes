import { Module } from '@nestjs/common';
import { NotFoundFallback } from '../common/http/not-found.fallback';
import { DatabaseModule } from '../infra/database/database.module';
import { HealthModule } from '../modules/health/health.module';
import { CoreModule } from './core.module';

/** Processo `api` (ADR-005): REST em /api/v1. */
@Module({
  imports: [CoreModule, DatabaseModule, HealthModule],
  providers: [NotFoundFallback],
})
export class ApiModule {}
