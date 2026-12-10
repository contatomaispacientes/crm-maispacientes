import { SOCIAL_PLATFORMS, type SocialPlatform, UuidSchema } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { z } from 'zod';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';

export const PUBLISH_JOB = 'publish';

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
    const queue = this.queues[platform];
    await enqueueForTenant(
      {
        add: (name: string, payload: PublishJob) =>
          queue.add(name, payload, {
            jobId: publishJobId(data.targetId, data.attempt),
            delay: Math.max(0, delayMs),
            attempts: 1,
            removeOnComplete: { age: KEEP_COMPLETED_S },
            removeOnFail: { age: KEEP_FAILED_S },
          }),
      },
      PUBLISH_JOB,
      data,
    );
  }
}
