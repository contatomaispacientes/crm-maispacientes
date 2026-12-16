import type { PostTargetStatus } from '@crmsociais/shared';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { Prisma } from '../../generated/prisma/client';
import type { AppPrismaService, TenantTx } from '../../prisma/app-prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { DispatchService, PreparedToDiscard } from './dispatch.service';
import type { PostsService } from './posts.service';

/**
 * Posts gerados pelo sistema a partir de um post-modelo oculto: ocorrências de série (spec 06) e
 * horários de fila (spec 11, ADR-027). Criar e agendar cada um, ou apagar os que ainda não saíram.
 */

/** Destinos que ainda não saíram e podem ser cancelados. */
export const CANCELABLE_TARGETS: PostTargetStatus[] = ['DRAFT', 'SCHEDULED', 'ON_HOLD'];

export const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

export interface LockedTargetStatus {
  id: string;
  status: PostTargetStatus;
}

/**
 * Apaga (lógico) os posts dados, como `remove`: cancela os destinos vivos e devolve o preparado a
 * descartar depois do commit. `keep` decide, com o post e os destinos já travados, quais ficam;
 * `clear` libera a marca do post-modelo (instante da série, horário da fila) para ele ser gerado de
 * novo. A trava segue a ordem por id, como a de `holds.service` (sem deadlock), e a de `lockPost`:
 * o post e depois os destinos (o dispatcher espera esta trava).
 */
export async function dropUnsentPosts(
  tx: TenantTx,
  deps: { audit: AuditService; dispatch: DispatchService },
  locationId: string,
  postIds: string[],
  options: {
    keep: (postId: string, targets: LockedTargetStatus[]) => boolean | Promise<boolean>;
    clear: Prisma.PostUncheckedUpdateInput;
    auditData: Record<string, unknown>;
    now?: Date;
  },
): Promise<{ discards: PreparedToDiscard[]; removed: number }> {
  const now = options.now ?? new Date();
  const discards: PreparedToDiscard[] = [];
  let removed = 0;
  for (const id of [...postIds].sort()) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM posts
      WHERE id = ${id}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
      FOR UPDATE`;
    if (rows.length === 0) continue;
    const targets = await tx.$queryRaw<LockedTargetStatus[]>`
      SELECT id, status::text AS status FROM post_targets WHERE post_id = ${id}::uuid FOR UPDATE`;
    if (await options.keep(id, targets)) continue;
    await tx.postTarget.updateMany({
      where: { postId: id, locationId, status: { in: CANCELABLE_TARGETS } },
      data: { status: 'CANCELED', statusChangedAt: now },
    });
    await tx.post.update({ where: { id }, data: { deletedAt: now, ...options.clear } });
    await deps.audit.record(
      {
        action: 'post.deleted',
        entity: 'post',
        entityId: id,
        data: { ...options.auditData, targets: targets.map((t) => ({ id: t.id, status: t.status })) },
      },
      tx,
    );
    discards.push(...(await deps.dispatch.takePrepared(tx, id)));
    removed += 1;
  }
  return { discards, removed };
}

/**
 * Cria um post gerado e o agenda no instante dele, na mesma transação. Erro de domínio no
 * agendamento (conta a reconectar, regra da rede, limite diário) desfaz tudo e `create` roda de novo
 * noutra transação, deixando o post como rascunho com o dia pretendido (LOP-02.4, FIL-03.5). `create`
 * devolve `null` quando não há o que criar. Outros erros (unicidade, modelo trocado) sobem para quem
 * chama.
 */
export async function createScheduledOrDraft(
  prisma: AppPrismaService,
  posts: PostsService,
  locationId: string,
  create: (tx: TenantTx) => Promise<{ id: string; at: Date } | null>,
  txOptions: { maxWait: number; timeout: number },
): Promise<'SCHEDULED' | 'DRAFT' | 'NONE'> {
  try {
    const afterCommit = await prisma.tenantTransaction(async (tx) => {
      const created = await create(tx);
      return created ? posts.scheduleWithin(tx, locationId, created.id, created.at) : null;
    }, txOptions);
    if (!afterCommit) return 'NONE';
    await afterCommit();
    return 'SCHEDULED';
  } catch (error) {
    if (!(error instanceof DomainException)) throw error;
  }
  const created = await prisma.tenantTransaction(create, txOptions);
  return created ? 'DRAFT' : 'NONE';
}
