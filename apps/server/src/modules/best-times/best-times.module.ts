import { Module } from '@nestjs/common';
import { BestTimesController } from './best-times.controller';
import { BestTimesService } from './best-times.service';

/** Melhor horário (spec 06, tarefa 3): só leitura do histórico e das horas ocupadas. */
@Module({
  controllers: [BestTimesController],
  providers: [BestTimesService],
  exports: [BestTimesService],
})
export class BestTimesModule {}
