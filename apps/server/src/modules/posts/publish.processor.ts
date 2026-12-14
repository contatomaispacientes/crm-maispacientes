import type { SocialPlatform } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { DelayedError, type Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import {
  publishQueueRate,
  PUBLISH_RATE_WINDOW_MS,
  PublishRateLimiter,
  publishConcurrency,
} from './publish-limits';
import { CommentService } from './comment.service';
import { PrepareService } from './prepare.service';
import {
  COMMENT_JOB,
  CommentJobSchema,
  DISCARD_JOB,
  DiscardJobSchema,
  PREPARE_JOB,
  PrepareJobSchema,
  PUBLISH_JOB,
  type PostJob,
  PublishJobSchema,
  publishQueueName,
  VERIFY_COMMENT_JOB,
  VERIFY_JOB,
} from './publish-queue';
import { PublishService } from './publish.service';

/**
 * O worker nasce parado (`autorun: false`): a concorrência e o limitador vêm do ambiente validado,
 * que o decorator não enxerga, e são aplicados antes do primeiro job (Regra 12).
 */
const WORKER_OPTIONS = { autorun: false } as const;

/**
 * Consumidor das filas `publish-<rede>` (processo worker). O payload é conferido com o schema
 * estrito do job antes de tudo: só ids (AGE-NF6). `@Injectable` aqui guarda os tipos do construtor
 * para as subclasses.
 */
@Injectable()
abstract class PublishProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger('PublishProcessor');
  protected abstract readonly platform: SocialPlatform;

  constructor(
    private readonly service: PublishService,
    private readonly preparation: PrepareService,
    private readonly rate: PublishRateLimiter,
    private readonly comments: CommentService,
    @Inject(ENV) private readonly env: Env,
  ) {
    super();
  }

  /** Regra 12: concorrência (`PUBLISH_CONCURRENCY_<REDE>`) e limitador da fila (`PUBLISH_QUEUE_RATE_<REDE>`). */
  onApplicationBootstrap() {
    const worker = this.worker;
    worker.concurrency = publishConcurrency(this.env, this.platform);
    Object.assign(worker.opts, {
      limiter: { max: publishQueueRate(this.env, this.platform), duration: PUBLISH_RATE_WINDOW_MS },
    });
    worker.run().catch((error: unknown) => {
      this.logger.error(`worker de publicação parou: ${error instanceof Error ? error.message : error}`);
    });
  }

  process(job: Job<PostJob>, token?: string): Promise<void> {
    return processInTenant(job, async () => {
      if (job.name === PUBLISH_JOB) await this.publish(job, token);
      else if (job.name === VERIFY_JOB) await this.service.verify(PublishJobSchema.parse(job.data));
      else if (job.name === PREPARE_JOB) await this.preparation.prepare(PrepareJobSchema.parse(job.data));
      else if (job.name === DISCARD_JOB) await this.preparation.discard(DiscardJobSchema.parse(job.data));
      // Primeiro comentário (spec 03, Regra 4): sem o limite por conta da publicação; vale o da fila.
      else if (job.name === COMMENT_JOB) await this.comments.send(CommentJobSchema.parse(job.data));
      else if (job.name === VERIFY_COMMENT_JOB) await this.comments.verify(CommentJobSchema.parse(job.data));
      else throw new Error(`job de publicação desconhecido: ${job.name}`);
    });
  }

  /**
   * Limite da conta estourado: o job volta para a fila com atraso, sem gastar tentativa do BullMQ e
   * sem tocar no destino (`attempt` igual, segue `QUEUED`).
   */
  private async publish(job: Job<PostJob>, token: string | undefined): Promise<void> {
    const data = PublishJobSchema.parse(job.data);
    const wait = await this.rate.reserve(data);
    if (wait > 0) {
      this.logger.log({
        msg: 'publish_rate_delayed',
        locationId: data.locationId,
        targetId: data.targetId,
        wait,
      });
      await job.moveToDelayed(Date.now() + wait, token);
      throw new DelayedError();
    }
    await this.service.publish(data);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PostJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'publish_job_failed',
      jobId: job?.id,
      job: job?.name,
      locationId: job?.data.locationId,
      targetId: job?.data.targetId,
      error: error.name,
      attemptsMade: job?.attemptsMade,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de publicação: ${error.message}`);
  }
}

@Processor(publishQueueName('FACEBOOK'), WORKER_OPTIONS)
export class FacebookPublishProcessor extends PublishProcessor {
  protected readonly platform = 'FACEBOOK';
}

@Processor(publishQueueName('INSTAGRAM'), WORKER_OPTIONS)
export class InstagramPublishProcessor extends PublishProcessor {
  protected readonly platform = 'INSTAGRAM';
}

@Processor(publishQueueName('TIKTOK'), WORKER_OPTIONS)
export class TikTokPublishProcessor extends PublishProcessor {
  protected readonly platform = 'TIKTOK';
}

@Processor(publishQueueName('YOUTUBE'), WORKER_OPTIONS)
export class YouTubePublishProcessor extends PublishProcessor {
  protected readonly platform = 'YOUTUBE';
}

export const PUBLISH_PROCESSORS = [
  FacebookPublishProcessor,
  InstagramPublishProcessor,
  TikTokPublishProcessor,
  YouTubePublishProcessor,
];
