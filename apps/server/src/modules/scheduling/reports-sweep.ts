import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): lê só ids, fusos e meses, entre sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import { dueAutoMonth, monthOf, monthValue } from '../reports/report-month';
import {
  type AutoReportJob,
  autoReportJobId,
  MONTHLY_REPORT_JOB,
  REPORT_JOB_OPTIONS,
  REPORTS_QUEUE,
} from '../reports/reports-queue';
import { reportsSweepKey } from './scheduler-keys';

const HOUR_MS = 60 * 60_000;
const BATCH_SIZE = 500;
const SWEEP_DONE_TTL_SECONDS = 3 * 60 * 60;
const ENQUEUE_TIMEOUT_MS = 3_000;

/**
 * Envio automático do relatório mensal (REL-04.2, seção 3.6): uma vez por hora, lê com o `crm_system`
 * as sub-contas `ACTIVE` com o envio ligado e, no fuso de cada uma, a partir do dia 1º às 08:00,
 * enfileira o mês anterior se ainda não há entrega `AUTO` dele. O `jobId` por sub-conta e mês e o
 * único parcial no banco garantem um envio só; quem gera e envia é o worker, com RLS.
 */
@Injectable()
export class ReportsSweepService {
  private readonly logger = new Logger(ReportsSweepService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    @InjectQueue(REPORTS_QUEUE) private readonly queue: Queue<AutoReportJob>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Chamado a cada ciclo do scheduler; varre uma vez por hora. Nunca rejeita. */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(
          `varredura dos relatórios falhou: ${error instanceof Error ? error.message : error}`,
        );
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /** O desligamento espera a varredura em andamento. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async run(now: Date): Promise<void> {
    const hour = Math.floor(now.getTime() / HOUR_MS);
    if (await this.redis.exists(reportsSweepKey(hour))) return;
    let count = 0;
    let afterId: string | undefined;
    for (;;) {
      const batch = await this.system.reportSettings.findMany({
        where: {
          enabled: true,
          location: { status: 'ACTIVE' },
          ...(afterId && { locationId: { gt: afterId } }),
        },
        select: { locationId: true, location: { select: { agencyId: true, timezone: true } } },
        orderBy: { locationId: 'asc' },
        take: BATCH_SIZE,
      });
      const due = batch.flatMap((row) => {
        const month = dueAutoMonth(now, row.location.timezone);
        return month ? [{ ...row, month }] : [];
      });
      if (due.length > 0) {
        // `groupBy`: só as colunas do grant do `crm_system` (o `findMany` lê também o `id`).
        const sent = await this.system.reportDelivery.groupBy({
          by: ['locationId', 'month'],
          where: {
            kind: 'AUTO',
            locationId: { in: due.map((d) => d.locationId) },
            month: { in: [...new Set(due.map((d) => d.month))].map(monthValue) },
          },
        });
        const done = new Set(sent.map((d) => `${d.locationId}|${monthOf(d.month)}`));
        for (const row of due) {
          if (done.has(`${row.locationId}|${row.month}`)) continue;
          await this.enqueue({
            agencyId: row.location.agencyId,
            locationId: row.locationId,
            month: row.month,
            kind: 'AUTO',
          });
          count += 1;
        }
      }
      if (batch.length < BATCH_SIZE) break;
      afterId = batch[batch.length - 1]!.locationId;
    }
    await this.redis.set(reportsSweepKey(hour), now.toISOString(), 'EX', SWEEP_DONE_TTL_SECONDS);
    this.logger.log({ msg: 'reports_sweep', hour, enqueued: count });
  }

  /** Redis fora não pode deixar a varredura pendurada. */
  private async enqueue(data: AutoReportJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar o relatório')), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (name: string, payload: AutoReportJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, { ...REPORT_JOB_OPTIONS, ...opts }),
    };
    try {
      await Promise.race([
        enqueueForTenant(queue, MONTHLY_REPORT_JOB, data, {
          jobId: autoReportJobId(data.locationId, data.month),
        }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
