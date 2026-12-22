import {
  HISTORY_IMPORT_ACTIVE_STATUSES,
  HISTORY_IMPORT_FAILURE_MESSAGES,
  type HistoryImportBatchResult,
  type HistoryImportList,
  type HistoryImportView,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { runInTenant, tenantContext } from '../../common/tenant/tenant-context';
import type { HistoryImport } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { isUniqueViolation } from '../posts/occurrences';
import { HISTORY_PAGE_JOB, HistoryQueue, historyStepJobId } from './history-queue';
import { createHistoryImport, hasActiveImport, toHistoryImportView } from './history-store';
import {
  accountNotActive,
  historyAccountNotFound,
  historyImportNotFound,
  historyImportRunning,
} from './history.errors';

/**
 * Importação do histórico pela api (spec 15, seção 4.2): cria a linha `QUEUED` com o RLS da
 * sub-conta e enfileira o primeiro passo. O trabalho com a rede é do worker (`HistoryRunner`).
 */
@Injectable()
export class HistoryImportsService {
  private readonly logger = new Logger('HistoryImports');

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly queue: HistoryQueue,
  ) {}

  /** HIS-01.1, HIS-01.4: uma conta `ACTIVE` da sub-conta; outra sub-conta → 404 (HIS-05.2). */
  async start(
    locationId: string,
    userId: string,
    accountId: string,
    months: number,
  ): Promise<HistoryImportView> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, locationId },
      select: { id: true, status: true, location: { select: { timezone: true } } },
    });
    if (!account) throw historyAccountNotFound();
    if (account.status !== 'ACTIVE') throw accountNotActive();
    let row: HistoryImport;
    try {
      row = await this.create(locationId, userId, account, months, false);
    } catch (error) {
      if (isUniqueViolation(error)) throw historyImportRunning();
      throw error;
    }
    await this.kick(row);
    return toHistoryImportView(row);
  }

  /** HIS-01.2: todas as contas `ACTIVE` da sub-conta; as que já têm importação em andamento são puladas. */
  async startAll(locationId: string, userId: string, months: number): Promise<HistoryImportBatchResult> {
    const accounts = await this.prisma.db.socialAccount.findMany({
      where: { locationId, status: 'ACTIVE' },
      select: { id: true, status: true, location: { select: { timezone: true } } },
      orderBy: { id: 'asc' },
    });
    let started = 0;
    let skipped = 0;
    for (const account of accounts) {
      if (await hasActiveImport(this.prisma.db, account.id)) {
        skipped += 1;
        continue;
      }
      try {
        const row = await this.create(locationId, userId, account, months, true);
        await this.kick(row);
        started += 1;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        skipped += 1;
      }
    }
    return { started, skipped };
  }

  /**
   * HIS-01.2, HIS-05.1: todas as sub-contas ativas da agência, cada uma no seu contexto de tenant
   * (RLS da sub-conta). Só OWNER e ADMIN chegam aqui (`LOCATIONS_MANAGE`).
   */
  async startAgency(auth: AccessTokenPayload, months: number): Promise<HistoryImportBatchResult> {
    const locations = await this.prisma.db.location.findMany({
      where: { agencyId: auth.agencyId, status: 'ACTIVE' },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const total = { started: 0, skipped: 0 };
    for (const location of locations) {
      const result = await runInTenant(
        { agencyId: auth.agencyId, locationId: location.id, userId: auth.sub },
        () => this.startAll(location.id, auth.sub, months),
      );
      total.started += result.started;
      total.skipped += result.skipped;
    }
    return total;
  }

  /** HIS-01.5: a última importação de cada conta da sub-conta. */
  async list(locationId: string): Promise<HistoryImportList> {
    const rows = await this.prisma.db.historyImport.findMany({
      where: { locationId },
      orderBy: [{ accountId: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['accountId'],
    });
    return { items: rows.map(toHistoryImportView) };
  }

  /** HIS-01.6: para antes da próxima página; o que já entrou fica. Terminada, nada muda (204). */
  async cancel(locationId: string, importId: string): Promise<void> {
    const now = new Date();
    const changed = await this.prisma.tenantTransaction(async (tx) => {
      const { count } = await tx.historyImport.updateMany({
        where: { id: importId, locationId, status: { in: [...HISTORY_IMPORT_ACTIVE_STATUSES] } },
        data: {
          status: 'CANCELED',
          finishedAt: now,
          failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.CANCELED,
        },
      });
      if (count === 0) {
        const exists = await tx.historyImport.findFirst({
          where: { id: importId, locationId },
          select: { id: true },
        });
        if (!exists) throw historyImportNotFound();
        return false;
      }
      await this.audit.record(
        { action: 'history_import.canceled', entity: 'history_import', entityId: importId },
        tx,
      );
      return true;
    });
    if (changed) this.logger.log({ msg: 'history_import_canceled', locationId, importId });
  }

  private create(
    locationId: string,
    userId: string,
    account: { id: string; location: { timezone: string } },
    months: number,
    batch: boolean,
  ): Promise<HistoryImport> {
    return this.prisma.tenantTransaction(async (tx) => {
      const row = await createHistoryImport(tx, {
        locationId,
        accountId: account.id,
        months,
        auto: false,
        requestedBy: userId,
        timeZone: account.location.timezone,
        now: new Date(),
      });
      await this.audit.record(
        {
          action: 'history_import.started',
          entity: 'history_import',
          entityId: row.id,
          data: { accountId: account.id, months, ...(batch && { batch: true }) },
        },
        tx,
      );
      return row;
    });
  }

  /**
   * Primeiro passo na fila. Redis fora não recusa o pedido: a importação fica `QUEUED` e o
   * scheduler a retoma depois de 15 min (HIS-NF2).
   */
  private async kick(row: HistoryImport): Promise<void> {
    const agencyId = tenantContext.get().agencyId!;
    try {
      await this.queue.enqueue(
        HISTORY_PAGE_JOB,
        { agencyId, locationId: row.locationId, importId: row.id },
        historyStepJobId(HISTORY_PAGE_JOB, row.id, row.updatedAt),
      );
    } catch (error) {
      this.logger.warn({
        msg: 'history_import_not_enqueued',
        locationId: row.locationId,
        importId: row.id,
        error: error instanceof Error ? error.name : 'UNKNOWN',
      });
    }
  }
}
