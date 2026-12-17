import { Module } from '@nestjs/common';
import { GoalsProgressModule } from './goals-progress.module';
import { GoalsController } from './goals.controller';
import { GoalsService } from './goals.service';

/** Metas do mês e ajustes dos alertas na api (spec 13, seção 3.4). */
@Module({
  imports: [GoalsProgressModule],
  controllers: [GoalsController],
  providers: [GoalsService],
})
export class GoalsModule {}
