import { SOCIAL_PLATFORMS, type SocialPlatform, UuidSchema } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';

export const PUBLISH_JOB = 'publish';
/** Verificação antes de repetir (Regra 7b): mesmo payload do `publish`. */
export const VERIFY_JOB = 'verify';
/** Preparação antecipada (Regra 6). */
export const PREPARE_JOB = 'prepare';
/** Descarte do que a preparação deixou na rede (Regras 1.8 e 4, AGE-04.3). */
export const DISCARD_JOB = 'discard-prepared';
/** Primeiro comentário (spec 03, Regra 4.2). */
export const COMMENT_JOB = 'comment';
/** Verificação do comentário antes de repetir (spec 03, Regra 4.5). */
export const VERIFY_COMMENT_JOB = 'verify-comment';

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

/** Job `prepare`: a versão do post que se quer preparar (AGE-06.1, AGE-04.3). */
export const PrepareJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  targetId: UuidSchema,
  version: z.number().int().min(1),
});
export type PrepareJob = z.infer<typeof PrepareJobSchema>;

/**
 * Job `discard-prepared`: o estado vai **cifrado** (o mesmo texto de `publish_state_enc`), porque o
 * destino já não o guarda (AGE-NF6). `preparedVersion` só compõe o `jobId`.
 */
export const DiscardJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  targetId: UuidSchema,
  accountId: UuidSchema,
  preparedVersion: z.number().int().min(1),
  stateEnc: z.string().min(1).max(20_000),
});
export type DiscardJob = z.infer<typeof DiscardJobSchema>;

/**
 * Jobs `comment` e `verify-comment` (spec 03, Regra 4): o mesmo formato do `publish`, só ids
 * (CMP-NF6). `attempt` é o que a reserva do comentário espera gravar.
 */
export const CommentJobSchema = PublishJobSchema;
export type CommentJob = PublishJob;

/** O que passa pelas filas `publish-<rede>`. */
export type PostJob = PublishJob | PrepareJob | DiscardJob;

/** `attempt` é a chave de idempotência: cada reserva do dispatcher ganha um job novo. */
export const publishJobId = (targetId: string, attempt: number) => `publish-${targetId}-${attempt}`;
/**
 * Um `verify` por prazo vencido: o prazo novo (reconsulta, worker que caiu no meio da verificação)
 * ganha job novo, e os ciclos seguidos do dispatcher sobre o mesmo prazo viram um só.
 */
export const verifyJobId = (targetId: string, attempt: number, leaseUntil: Date) =>
  `verify-${targetId}-${attempt}-${leaseUntil.getTime()}`;

/** Um job `comment` por tentativa do comentário (Regra 4.2). */
export const commentJobId = (targetId: string, attempt: number) => `comment-${targetId}-${attempt}`;
/** Um `verify-comment` por prazo vencido, como o `verify` do post (Regra 4.5). */
export const verifyCommentJobId = (targetId: string, attempt: number, leaseUntil: Date) =>
  `verify-comment-${targetId}-${attempt}-${leaseUntil.getTime()}`;

/** Uma preparação por versão do post (Regra 5.7): ciclos seguidos e o `kick` viram um job só. */
export const prepareJobId = (targetId: string, version: number) => `prepare-${targetId}-${version}`;
export const discardJobId = (targetId: string, preparedVersion: number) =>
  `discard-${targetId}-${preparedVersion}`;

/** Regra 6.5: erro temporário tenta de novo 3 vezes, 1 min entre elas; depois, o caminho completo. */
const PREPARE_RETRY = { attempts: 3, backoff: { type: 'fixed', delay: 60_000 } } as const;
/** Descarte: 5 tentativas, exponencial a partir de 1 min. */
const DISCARD_RETRY = { attempts: 5, backoff: { type: 'exponential', delay: 60_000 } } as const;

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
  private readonly queues: Record<SocialPlatform, Queue<PostJob>>;

  constructor(
    @InjectQueue(publishQueueName('FACEBOOK')) facebook: Queue<PostJob>,
    @InjectQueue(publishQueueName('INSTAGRAM')) instagram: Queue<PostJob>,
    @InjectQueue(publishQueueName('TIKTOK')) tiktok: Queue<PostJob>,
    @InjectQueue(publishQueueName('YOUTUBE')) youtube: Queue<PostJob>,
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

  /**
   * Spec 03, Regra 4.2 e 4.6: o `kick` depois do `PUBLISHED` e o dispatcher mandam o mesmo `jobId`
   * (`comment-<targetId>-<attempt>`), então o repetido é ignorado. Só um job que falhou antes de
   * reservar (o comentário segue `PENDING`/`RETRYING`) volta para a fila. Sem retry no BullMQ: as
   * novas tentativas são do banco (Regra 4.4).
   */
  async ensureComment(platform: SocialPlatform, job: CommentJob, delayMs = 0): Promise<void> {
    const data = CommentJobSchema.parse(job);
    const existing = await withTimeout(
      this.queues[platform].getJob(commentJobId(data.targetId, data.attempt)),
    );
    if (existing) {
      if (await existing.isFailed()) await withTimeout(existing.retry('failed'));
      return;
    }
    await this.add(platform, COMMENT_JOB, data, commentJobId(data.targetId, data.attempt), {
      delay: Math.max(0, Math.round(delayMs)),
      removeOnFail: { age: KEEP_FAILED_S },
    });
  }

  /** Spec 03, Regra 4.5. Sem retry no BullMQ: o dispatcher manda outro quando o prazo vencer de novo. */
  async enqueueVerifyComment(platform: SocialPlatform, job: CommentJob, leaseUntil: Date): Promise<void> {
    const data = CommentJobSchema.parse(job);
    await this.add(
      platform,
      VERIFY_COMMENT_JOB,
      data,
      verifyCommentJobId(data.targetId, data.attempt, leaseUntil),
      { removeOnFail: { age: KEEP_FAILED_S } },
    );
  }

  /** Regra 5.7 e 2.6. O `jobId` por versão ignora o repetido (inclusive o que já desistiu). */
  async enqueuePrepare(platform: SocialPlatform, job: PrepareJob): Promise<void> {
    const data = PrepareJobSchema.parse(job);
    await this.add(platform, PREPARE_JOB, data, prepareJobId(data.targetId, data.version), {
      ...PREPARE_RETRY,
      removeOnFail: { age: KEEP_FAILED_S },
    });
  }

  /** Regras 1.8 e 4 (AGE-04.3). */
  async enqueueDiscard(platform: SocialPlatform, job: DiscardJob): Promise<void> {
    const data = DiscardJobSchema.parse(job);
    await this.add(platform, DISCARD_JOB, data, discardJobId(data.targetId, data.preparedVersion), {
      ...DISCARD_RETRY,
      removeOnFail: { age: KEEP_FAILED_S },
    });
  }

  private async add<T extends PostJob>(
    platform: SocialPlatform,
    name: string,
    data: T,
    jobId: string,
    opts: JobsOptions,
  ): Promise<void> {
    const queue = this.queues[platform];
    await withTimeout(
      enqueueForTenant(
        {
          add: (jobName: string, payload: T) =>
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
