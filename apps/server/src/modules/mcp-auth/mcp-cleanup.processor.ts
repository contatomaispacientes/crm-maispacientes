import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { McpCleanupService } from './mcp-cleanup.service';

export const MCP_AUTH_QUEUE = 'mcp-auth';
export const MCP_CLEANUP_JOB = 'mcp-cleanup';
/** Todo dia às 04:30 de São Paulo, depois da limpeza de uploads (04:00). */
export const MCP_CLEANUP_PATTERN = '30 4 * * *';
const MCP_CLEANUP_SCHEDULER = 'mcp-cleanup-daily';

/**
 * Consumidor da fila `mcp-auth` (processo worker). A repetição diária é um job scheduler do
 * BullMQ, gravado no Redis com id fixo: várias instâncias do worker não duplicam o job. O job
 * não tem tenant: só toca tabelas da classe Sistema (seção 3.5).
 */
@Processor(MCP_AUTH_QUEUE)
export class McpCleanupProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(McpCleanupProcessor.name);

  constructor(
    private readonly cleanup: McpCleanupService,
    @InjectQueue(MCP_AUTH_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  onModuleInit() {
    this.queue.on('error', (error) => this.logger.warn(`fila do conector indisponível: ${error.message}`));
    // Sem esperar: com o Redis fora, o worker sobe e o agendamento entra quando ele voltar.
    void this.queue
      .upsertJobScheduler(
        MCP_CLEANUP_SCHEDULER,
        { pattern: MCP_CLEANUP_PATTERN, tz: 'America/Sao_Paulo' },
        {
          name: MCP_CLEANUP_JOB,
          data: {},
          opts: { removeOnComplete: { age: 2 * 86_400 }, removeOnFail: { age: 7 * 86_400 } },
        },
      )
      .catch((error: Error) => this.logger.warn(`limpeza do conector não agendada: ${error.message}`));
  }

  async process(job: Job): Promise<void> {
    if (job.name !== MCP_CLEANUP_JOB) throw new Error(`job do conector desconhecido: ${job.name}`);
    const result = await this.cleanup.purge();
    this.logger.log({ msg: 'mcp_cleanup', ...result });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker do conector: ${error.message}`);
  }
}
