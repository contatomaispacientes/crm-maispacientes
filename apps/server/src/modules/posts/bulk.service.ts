import { randomUUID } from 'node:crypto';
import {
  BULK_FAILURE_CODES,
  BULK_FAILURE_MESSAGES,
  BULK_MAX_POSTS,
  type BulkBodyInput,
  type BulkFailureCode,
  type BulkResult,
} from '@crmsociais/shared';
import { Injectable, NotImplementedException } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { captionPreview } from './post-view';
import { bulkTooLarge } from './posts.errors';
import { PostsService } from './posts.service';

const FAILURE_CODES: ReadonlySet<string> = new Set(BULK_FAILURE_CODES);

/** Erro de domínio que vira linha de `failed`; o resto interrompe a ação (Regra 3.2). */
function failureCode(error: unknown): BulkFailureCode | null {
  return error instanceof DomainException && FAILURE_CODES.has(error.code)
    ? (error.code as BulkFailureCode)
    : null;
}

/**
 * Ações em massa (Regra 3 da spec 03, CMP-10.2–10.7): cada post na sua própria transação, pelo
 * mesmo service da ação individual. O RLS esconde o post de outra sub-conta, que sai como
 * `POST_NOT_FOUND`.
 */
@Injectable()
export class BulkService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly posts: PostsService,
    private readonly audit: AuditService,
  ) {}

  async apply(locationId: string, body: BulkBodyInput): Promise<BulkResult> {
    // SET_CATEGORY e ADD_TAGS (spec 12) entram na tarefa 3; até lá, nunca caem no DELETE abaixo.
    if (body.action === 'SET_CATEGORY' || body.action === 'ADD_TAGS') throw new NotImplementedException();
    const postIds = [...new Set(body.postIds)];
    if (postIds.length > BULK_MAX_POSTS) throw bulkTooLarge(BULK_MAX_POSTS);

    const bulkId = randomUUID();
    const timeZone =
      body.action === 'SHIFT'
        ? (
            await this.prisma.db.location.findFirstOrThrow({
              where: { id: locationId },
              select: { timezone: true },
            })
          ).timezone
        : '';

    const failures: Array<{ postId: string; code: BulkFailureCode }> = [];
    for (const postId of postIds) {
      try {
        if (body.action === 'SHIFT') {
          await this.posts.shift(
            locationId,
            postId,
            { amount: body.amount, unit: body.unit, timeZone },
            bulkId,
          );
        } else if (body.action === 'CANCEL') {
          await this.posts.applyCancel(locationId, postId, bulkId);
        } else {
          await this.posts.remove(locationId, postId, bulkId);
        }
      } catch (error) {
        const code = failureCode(error);
        if (!code) throw error;
        failures.push({ postId, code });
      }
    }

    const captions = new Map(
      failures.length === 0
        ? []
        : (
            await this.prisma.db.post.findMany({
              where: { id: { in: failures.map((f) => f.postId) }, locationId },
              select: { id: true, caption: true },
            })
          ).map((p) => [p.id, captionPreview(p.caption)]),
    );
    const failed = failures.map(({ postId, code }) => ({
      postId,
      captionPreview: captions.get(postId) ?? '',
      code,
      message: BULK_FAILURE_MESSAGES[code],
    }));
    const result: BulkResult = { total: postIds.length, succeeded: postIds.length - failed.length, failed };

    const failedByCode: Partial<Record<BulkFailureCode, number>> = {};
    for (const { code } of failures) failedByCode[code] = (failedByCode[code] ?? 0) + 1;
    await this.audit.record({
      action: 'post.bulk_action',
      entity: 'post',
      data: {
        bulkId,
        action: body.action,
        ...(body.action === 'SHIFT' && { shift: { amount: body.amount, unit: body.unit } }),
        total: result.total,
        succeeded: result.succeeded,
        failed: failedByCode,
      },
    });
    return result;
  }
}
