import { HISTORY_IMPORT_ACTIVE_STATUSES, type HistoryImportView, localDate } from '@crmsociais/shared';
import type { HistoryImport } from '../../generated/prisma/client';
import type { AppPrismaService, TenantTx } from '../../prisma/app-prisma.service';

/**
 * Marca de fase em `history_imports.cursor`: as páginas de posts acabaram e falta o histórico
 * diário (`history-account-days`). Nenhuma rede devolve este texto como cursor. Com ela, a
 * retomada (HIS-NF2) sabe de onde continuar só com o id da importação.
 */
export const HISTORY_PAGES_DONE = 'crm:pages-done';

/** Primeiro dia local do período pedido (`months` meses antes de hoje, no fuso da sub-conta). */
export function historySinceDate(now: Date, months: number, timeZone: string): string {
  const [year, month, day] = localDate(now, timeZone).split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 - months, 1));
  // Último dia do mês de destino, para 31/03 − 1 mês não virar 03/03.
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

/** Coluna `date` (Postgres `date`) a partir de `YYYY-MM-DD`. */
export const dbDate = (date: string) => new Date(`${date}T00:00:00.000Z`);

/** O OWNER ativo mais antigo da agência: autor da importação que veio de um convite (HIS-02.1). */
export async function oldestOwnerId(
  tx: TenantTx | AppPrismaService['db'],
  agencyId: string,
): Promise<string | null> {
  const owner = await tx.user.findFirst({
    where: { agencyId, agencyRole: 'OWNER', active: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  return owner?.id ?? null;
}

export interface NewHistoryImport {
  locationId: string;
  accountId: string;
  months: number;
  auto: boolean;
  requestedBy: string;
  timeZone: string;
  now: Date;
}

/** Cria a importação `QUEUED`. O único parcial por conta recusa uma segunda em andamento (HIS-01.4). */
export function createHistoryImport(tx: TenantTx, input: NewHistoryImport): Promise<HistoryImport> {
  return tx.historyImport.create({
    data: {
      locationId: input.locationId,
      accountId: input.accountId,
      since: dbDate(historySinceDate(input.now, input.months, input.timeZone)),
      auto: input.auto,
      requestedBy: input.requestedBy,
    },
  });
}

/** Já existe importação `QUEUED` ou `RUNNING` para a conta (HIS-01.2, HIS-01.4). */
export async function hasActiveImport(
  tx: TenantTx | AppPrismaService['db'],
  accountId: string,
): Promise<boolean> {
  const found = await tx.historyImport.findFirst({
    where: { accountId, status: { in: [...HISTORY_IMPORT_ACTIVE_STATUSES] } },
    select: { id: true },
  });
  return found !== null;
}

export function toHistoryImportView(row: HistoryImport): HistoryImportView {
  return {
    id: row.id,
    accountId: row.accountId,
    status: row.status,
    since: row.since.toISOString().slice(0, 10),
    auto: row.auto,
    postsFound: row.postsFound,
    postsImported: row.postsImported,
    postsSkipped: row.postsSkipped,
    daysImported: row.daysImported,
    failureMessage: row.failureMessage,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
