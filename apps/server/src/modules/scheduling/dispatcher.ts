import { Injectable, Logger } from '@nestjs/common';
import { runInTenant } from '../../common/tenant/tenant-context';
// Cliente de sistema (permitido em modules/scheduling): lê só ids e horários, entre sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import { DispatchService } from '../posts/dispatch.service';

/** Ciclo do dispatcher (Regra 5). */
export const DISPATCH_INTERVAL_MS = 5_000;
/** Até quanto antes do horário a reserva acontece (Regra 5.1). */
const LOOKAHEAD_MS = 60_000;
/** Vencido há mais que isso espera decisão (AGE-05.3). */
const OVERDUE_MS = 30 * 60_000;
/** Preparação antecipada (Regra 5.7, AGE-06.1). */
const PREPARE_AHEAD_MS = 10 * 60_000;
/** `QUEUED` há mais que isso pode ter perdido o job (Regra 5.6). */
const STUCK_QUEUED_MS = 2 * 60_000;
/** Por passo e por ciclo: o resto fica para o próximo, 5 s depois. */
const BATCH = 500;

interface Row {
  id: string;
  locationId: string;
  location: { agencyId: string };
}

type Step = 'held' | 'overdue' | 'reserved' | 'requeued' | 'verify' | 'prepare' | 'comment' | 'verifyComment';

/**
 * Dispatcher do scheduler (Regra 5, AGE-05, AGE-09.1, AGE-10; primeiro comentário da spec 03, Regra 4.6). O cliente de sistema só escolhe os
 * ids; cada passo que grava roda no contexto da sub-conta (cliente do app, RLS), com escrita
 * condicional. Uma leitura velha não faz mal: o `WHERE` de cada passo reavalia o estado.
 */
@Injectable()
export class Dispatcher {
  private readonly logger = new Logger(Dispatcher.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    private readonly dispatch: DispatchService,
  ) {}

  /** Um ciclo; dois ao mesmo tempo viram um. Nunca rejeita. */
  tick(): Promise<void> {
    this.running ??= this.run()
      .catch((error: unknown) => {
        this.logger.warn(`ciclo do dispatcher falhou: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /** O desligamento espera o ciclo em andamento. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async run(): Promise<void> {
    const started = Date.now();
    const now = new Date(started);
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const ahead = new Date(now.getTime() + LOOKAHEAD_MS);
    const select = { id: true, locationId: true, location: { select: { agencyId: true } } };
    const counts: Record<Step, number> = {
      held: 0,
      overdue: 0,
      reserved: 0,
      requeued: 0,
      verify: 0,
      prepare: 0,
      comment: 0,
      verifyComment: 0,
    };

    // 4. Retenção de segurança: antes da reserva, para não gastar o lote com conta sem acesso.
    counts.held = await this.step(
      await this.system.postTarget.findMany({
        where: {
          status: { in: ['SCHEDULED', 'RETRYING', 'QUEUED'] },
          account: { status: { not: 'ACTIVE' } },
        },
        select,
        take: BATCH,
      }),
      (ids) => this.dispatch.holdUnusable(ids),
    );

    // 5. Vencidos há mais de 30 min (AGE-05.3).
    counts.overdue = await this.step(
      await this.system.postTarget.findMany({
        where: { status: 'SCHEDULED', runAt: { lt: ago(OVERDUE_MS) } },
        select,
        orderBy: { runAt: 'asc' },
        take: BATCH,
      }),
      (ids) => this.dispatch.holdOverdue(ids),
    );

    // 1 a 3. Reserva do que vence em até 60 s, em ordem de horário.
    counts.reserved = await this.step(
      await this.system.postTarget.findMany({
        where: {
          OR: [
            { status: 'SCHEDULED', runAt: { lte: ahead, gte: ago(OVERDUE_MS) } },
            { status: 'RETRYING', nextAttemptAt: { lte: ahead } },
          ],
        },
        select,
        orderBy: [{ runAt: 'asc' }],
        take: BATCH,
      }),
      (ids) => this.dispatch.reserve(ids),
    );

    // 6. Jobs perdidos e envios sem dono.
    counts.requeued = await this.step(
      await this.system.postTarget.findMany({
        where: { status: 'QUEUED', queuedAt: { lt: ago(STUCK_QUEUED_MS) } },
        select,
        take: BATCH,
      }),
      (ids) => this.dispatch.recoverQueued(ids),
    );
    counts.verify = await this.step(
      await this.system.postTarget.findMany({
        where: { status: 'PUBLISHING', leaseUntil: { lt: now } },
        select,
        take: BATCH,
      }),
      (ids) => this.dispatch.verifyExpired(ids),
    );

    // 7. Preparação aos 10 min (Regra 6). A edição zera `prepared_version`: os já preparados
    // na versão atual ficam de fora daqui; o passo no tenant ainda confere a versão do post.
    counts.prepare = await this.step(
      await this.system.postTarget.findMany({
        where: {
          status: 'SCHEDULED',
          preparedVersion: null,
          runAt: { lte: new Date(now.getTime() + PREPARE_AHEAD_MS), gte: ago(OVERDUE_MS) },
        },
        select,
        orderBy: { runAt: 'asc' },
        take: BATCH,
      }),
      (ids) => this.dispatch.prepare(ids),
    );

    // Spec 03, Regra 4.6: primeiros comentários vencidos e envios de comentário sem dono. O
    // cliente de sistema lê só ids, sub-conta, status e horários (`post_comments`, CMP-NF6).
    const commentSelect = { targetId: true, locationId: true, location: { select: { agencyId: true } } };
    const byTarget = (rows: { targetId: string; locationId: string; location: { agencyId: string } }[]) =>
      rows.map(({ targetId, ...row }) => ({ id: targetId, ...row }));
    counts.comment = await this.step(
      byTarget(
        await this.system.postComment.findMany({
          where: { status: { in: ['PENDING', 'RETRYING'] }, nextAttemptAt: { lte: ahead } },
          select: commentSelect,
          orderBy: { nextAttemptAt: 'asc' },
          take: BATCH,
        }),
      ),
      (ids) => this.dispatch.comments(ids),
    );
    counts.verifyComment = await this.step(
      byTarget(
        await this.system.postComment.findMany({
          where: { status: 'SENDING', leaseUntil: { lt: now } },
          select: commentSelect,
          take: BATCH,
        }),
      ),
      (ids) => this.dispatch.verifyComments(ids),
    );

    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const log = { msg: 'dispatcher_tick', dispatcher_tick_ms: Date.now() - started, ...counts };
    if (total > 0) this.logger.log(log);
    else this.logger.debug(log);
  }

  /** Agrupa por sub-conta e roda o passo no contexto de cada uma. Uma sub-conta com erro não para as outras. */
  private async step(rows: Row[], handle: (ids: string[]) => Promise<number>): Promise<number> {
    const byLocation = new Map<string, { agencyId: string; ids: string[] }>();
    for (const row of rows) {
      const group = byLocation.get(row.locationId) ?? { agencyId: row.location.agencyId, ids: [] };
      group.ids.push(row.id);
      byLocation.set(row.locationId, group);
    }
    let count = 0;
    for (const [locationId, { agencyId, ids }] of byLocation) {
      try {
        count += await runInTenant({ agencyId, locationId }, () => handle(ids));
      } catch (error) {
        this.logger.warn({
          msg: 'dispatcher_step_failed',
          locationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return count;
  }
}
