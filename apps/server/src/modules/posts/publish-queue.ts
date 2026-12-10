import { SOCIAL_PLATFORMS, type SocialPlatform, UuidSchema } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';

export const PUBLISH_JOB = 'publish';
/** Verificação antes de repetir (Regra 7b): mesmo payload do `publish`. */
export const VERIFY_JOB = 'verify';

/** Uma fila por rede (Regra 12): o limite de uma rede não segura as outras. */
export const publishQueueName = (platform: SocialPlatform) => `publish-${platform.toLowerCase()}`;
export const PUBLISH_QUEUES = SOCIAL_PLATFORMS.map(publishQueueName);

/** Jobs concluídos ficam 24 h: o `jobId` repetido da recuperação (Regra 5.6) é ignorado. */
const KEEP_COMPLETED_S = 86_400;
const KEEP_FAILED_S = 7 * 86_400;

/**
 * Payload do job `publish`: só ids (AGE-NF6). `strictObject`: um campo a mais (um token, uma
 * legenda) é recusado pelo consumidor.
 */
export const PublishJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  targetId: UuidSchema,
  attempt: z.number().int().min(1),
});
export type PublishJob = z.infer<typeof PublishJobSchema>;

/** `attempt` é a chave de idempotência: cada reserva do dispatcher ganha um job novo. */
export const publishJobId = (targetId: string, attempt: number) => `publish-${targetId}-${attempt}`;
/**
 * Um `verify` por prazo vencido: o prazo novo (reconsulta, worker que caiu no meio da verificação)
 * ganha job novo, e os ciclos seguidos do dispatcher sobre o mesmo prazo viram um só.
 */
export const verifyJobId = (targetId: string, attempt: number, leaseUntil: Date) =>
  `verify-${targetId}-${attempt}-${leaseUntil.getTime()}`;

/** Redis fora não pode pendurar o ciclo nem a requisição: o BullMQ espera a conexão voltar. */
const ENQUEUE_TIMEOUT_MS = 3_000;

function withTimeout<T>(task: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout ao enfileirar')), ENQUEUE_TIMEOUT_MS);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Enfileira nas filas `publish-<rede>`. Sem `attempts` no BullMQ: quem decide repetir é o banco
 * (Regra 8), que sobrevive à perda do Redis.
 */
@Injectable()
export class PublishQueue {
  private readonly queues: Record<SocialPlatform, Queue<PublishJob>>;

  constructor(
    @InjectQueue(publishQueueName('FACEBOOK')) facebook: Queue<PublishJob>,
    @InjectQueue(publishQueueName('INSTAGRAM')) instagram: Queue<PublishJob>,
    @InjectQueue(publishQueueName('TIKTOK')) tiktok: Queue<PublishJob>,
    @InjectQueue(publishQueueName('YOUTUBE')) youtube: Queue<PublishJob>,
  ) {
    this.queues = { FACEBOOK: facebook, INSTAGRAM: instagram, TIKTOK: tiktok, YOUTUBE: youtube };
  }

  async enqueuePublish(platform: SocialPlatform, job: PublishJob, delayMs = 0): Promise<void> {
    const data = PublishJobSchema.parse(job);
    await this.add(platform, PUBLISH_JOB, data, publishJobId(data.targetId, data.attempt), {
      delay: Math.max(0, Math.round(delayMs)),
      removeOnFail: { age: KEEP_FAILED_S },
    });
  }

  /**
   * Recuperação (Regra 5.6): o mesmo `jobId` de antes. Job que ainda existe é ignorado pelo BullMQ
   * (inclusive o concluído, guardado 24 h); só um que falhou antes de reservar volta para a fila.
   */
  async ensurePublish(platform: SocialPlatform, job: PublishJob): Promise<void> {
    const data = PublishJobSchema.parse(job);
    const existing = await withTimeout(
      this.queues[platform].getJob(publishJobId(data.targetId, data.attempt)),
    );
    if (existing && (await existing.isFailed())) {
      await withTimeout(existing.retry('failed'));
      return;
    }
    await this.enqueuePublish(platform, data);
  }

  /** Regra 7b. Sem retry no BullMQ: se falhar, o dispatcher manda outro quando o prazo vencer de novo. */
  async enqueueVerify(platform: SocialPlatform, job: PublishJob, leaseUntil: Date): Promise<void> {
    const data = PublishJobSchema.parse(job);
    await this.add(platform, VERIFY_JOB, data, verifyJobId(data.targetId, data.attempt, leaseUntil), {
      removeOnFail: { age: KEEP_FAILED_S },
    });
  }

  private async add(
    platform: SocialPlatform,
    name: string,
    data: PublishJob,
    jobId: string,
    opts: JobsOptions,
  ): Promise<void> {
    const queue = this.queues[platform];
    await withTimeout(
      enqueueForTenant(
        {
          add: (jobName: string, payload: PublishJob) =>
            queue.add(jobName, payload, {
              jobId,
              attempts: 1,
              removeOnComplete: { age: KEEP_COMPLETED_S },
              ...opts,
            }),
        },
        name,
        data,
      ),
    );
  }
}
