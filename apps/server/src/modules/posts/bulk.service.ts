import { randomUUID } from 'node:crypto';
import {
  BULK_FAILURE_CODES,
  BULK_FAILURE_MESSAGES,
  BULK_MAX_POSTS,
  type BulkBodyInput,
  type BulkFailureCode,
  type BulkResult,
  can,
  LABEL_ERROR_MESSAGES,
  type LabelErrorCode,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { assertCategoryUsable, assertTagsExist, changePostLabels } from '../labels/label-store';
import { captionPreview } from './post-view';
import { bulkTooLarge, forbidden } from './posts.errors';
import { PostsService } from './posts.service';

const FAILURE_CODES: ReadonlySet<string> = new Set(BULK_FAILURE_CODES);

/**
 * Categoria ou tags apagadas (ou a categoria arquivada) por outra pessoa no meio de "Definir
 * categoria"/"Adicionar tags": os posts já marcados ficam, e os seguintes saem como falha por post.
 * Sem código próprio no shared, a linha usa `POST_VALIDATION_FAILED` com a mensagem do erro.
 */
const LABEL_FAILURES: ReadonlySet<string> = new Set<LabelErrorCode>([
  'CATEGORY_NOT_FOUND',
  'CATEGORY_ARCHIVED',
  'TAG_NOT_FOUND',
]);

interface Failure {
  code: BulkFailureCode;
  message: string;
}

/** Erro de domínio que vira linha de `failed`; o resto interrompe a ação (Regra 3.2). */
function failureOf(error: unknown): Failure | null {
  if (!(error instanceof DomainException)) return null;
  if (FAILURE_CODES.has(error.code)) {
    const code = error.code as BulkFailureCode;
    return { code, message: BULK_FAILURE_MESSAGES[code] };
  }
  if (LABEL_FAILURES.has(error.code)) {
    return {
      code: 'POST_VALIDATION_FAILED',
      message: LABEL_ERROR_MESSAGES[error.code as LabelErrorCode],
    };
  }
  return null;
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
    // A rota exige POSTS_EDIT (marcar, CAT-06.1); adiar, cancelar e apagar seguem com POSTS_PUBLISH.
    const labeling = body.action === 'SET_CATEGORY' || body.action === 'ADD_TAGS';
    if (!labeling && !canPublish()) throw forbidden();
    const postIds = [...new Set(body.postIds)];
    if (postIds.length > BULK_MAX_POSTS) throw bulkTooLarge(BULK_MAX_POSTS);
    // CAT-03.5: a categoria (ativa) e as tags são da sub-conta, senão a ação inteira responde 404/422.
    if (labeling) {
      await this.prisma.tenantTransaction(async (tx) => {
        if (body.action === 'SET_CATEGORY' && body.categoryId) {
          await assertCategoryUsable(tx, locationId, body.categoryId);
        }
        if (body.action === 'ADD_TAGS') await assertTagsExist(tx, locationId, body.tagIds);
      });
    }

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

    const failures: Array<{ postId: string } & Failure> = [];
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
        } else if (body.action === 'DELETE') {
          await this.posts.remove(locationId, postId, bulkId);
        } else {
          // CAT-03.2: marcação não é recusada pelo estado do post.
          const change =
            body.action === 'SET_CATEGORY' ? { categoryId: body.categoryId } : { addTagIds: body.tagIds };
          await this.prisma.tenantTransaction((tx) =>
            changePostLabels(tx, this.audit, locationId, postId, change, { bulkId }),
          );
        }
      } catch (error) {
        const failure = failureOf(error);
        if (!failure) throw error;
        failures.push({ postId, ...failure });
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
    const failed = failures.map(({ postId, code, message }) => ({
      postId,
      captionPreview: captions.get(postId) ?? '',
      code,
      message,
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
        ...(body.action === 'SET_CATEGORY' && { categoryId: body.categoryId }),
        ...(body.action === 'ADD_TAGS' && { tagIds: body.tagIds }),
        total: result.total,
        succeeded: result.succeeded,
        failed: failedByCode,
      },
    });
    return result;
  }
}

/** POSTS_PUBLISH no papel efetivo da sub-conta (a rota só exigiu POSTS_EDIT). */
function canPublish(): boolean {
  const { agencyRole, locationRole } = tenantContext.get();
  return !!agencyRole && can({ agencyRole, locationRole }, 'POSTS_PUBLISH');
}
