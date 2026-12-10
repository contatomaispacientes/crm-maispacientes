import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import {
  PUBLISH_JOB,
  type PublishJob,
  PublishJobSchema,
  publishQueueName,
  VERIFY_JOB,
} from './publish-queue';
import { PublishService } from './publish.service';

/**
 * Consumidor das filas `publish-<rede>` (processo worker). O payload é conferido com o schema
 * estrito antes de tudo: só ids (AGE-NF6). `prepare` e `discard-prepared` entram nas próximas
 * tarefas. `@Injectable` aqui guarda os tipos do construtor para as subclasses.
 */
@Injectable()
abstract class PublishProcessor extends WorkerHost {
  private readonly logger = new Logger('PublishProcessor');

  constructor(private readonly service: PublishService) {
    super();
  }

  process(job: Job<PublishJob>): Promise<void> {
    return processInTenant(job, async () => {
      const data = PublishJobSchema.parse(job.data);
      if (job.name === PUBLISH_JOB) await this.service.publish(data);
      else if (job.name === VERIFY_JOB) await this.service.verify(data);
      else throw new Error(`job de publicação desconhecido: ${job.name}`);
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PublishJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'publish_job_failed',
      jobId: job?.id,
      job: job?.name,
      locationId: job?.data.locationId,
      targetId: job?.data.targetId,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de publicação: ${error.message}`);
  }
}

@Processor(publishQueueName('FACEBOOK'))
export class FacebookPublishProcessor extends PublishProcessor {}

@Processor(publishQueueName('INSTAGRAM'))
export class InstagramPublishProcessor extends PublishProcessor {}

@Processor(publishQueueName('TIKTOK'))
export class TikTokPublishProcessor extends PublishProcessor {}

@Processor(publishQueueName('YOUTUBE'))
export class YouTubePublishProcessor extends PublishProcessor {}

export const PUBLISH_PROCESSORS = [
  FacebookPublishProcessor,
  InstagramPublishProcessor,
  TikTokPublishProcessor,
  YouTubePublishProcessor,
];
