import {
  HISTORY_DAYS,
  HISTORY_IMPORT_ACTIVE_STATUSES,
  type HistoryImportView,
  localDate,
} from '@crmsociais/shared';
import type { HistoryImport } from '../../generated/prisma/client';
import type { AppPrismaService, TenantTx } from '../../prisma/app-prisma.service';

/**
 * Marca de fase em `history_imports.cursor`: as páginas de posts acabaram e falta o histórico
 * diário (`history-account-days`). Nenhuma rede devolve este texto como cursor. Com ela, a
 * retomada (HIS-NF2) sabe de onde continuar só com o id da importação.
 */
export const HISTORY_PAGES_DONE = 'crm:pages-done';

/** Dias de histórico diário por job (HIS-05.5): o Instagram faz uma chamada por dia. */
export const HISTORY_DAYS_WINDOW = 10;
/** Janelas do histórico diário: `HISTORY_DAYS` dias em blocos de `HISTORY_DAYS_WINDOW`. */
export const HISTORY_DAYS_WINDOWS = Math.ceil(HISTORY_DAYS / HISTORY_DAYS_WINDOW);
const DAYS_CURSOR_PREFIX = 'crm:days:';

/** Marca da fase diária com `done` janelas já gravadas (`HISTORY_PAGES_DONE` = nenhuma). */
export const historyDaysCursor = (done: number) =>
  done === 0 ? HISTORY_PAGES_DONE : `${DAYS_CURSOR_PREFIX}${done}`;

/** Janela diária da vez, ou `null` se o cursor ainda é de páginas de posts. */
export function historyDaysWindow(cursor: string | null): number | null {
  if (cursor === HISTORY_PAGES_DONE) return 0;
  if (!cursor?.startsWith(DAYS_CURSOR_PREFIX)) return null;
  const done = Number(cursor.slice(DAYS_CURSOR_PREFIX.length));
  return Number.isInteger(done) && done >= 0 && done < HISTORY_DAYS_WINDOWS ? done : null;
}

/**
 * `metric_syncs.native_seen_at` (HIS-04.1) só avança, nunca recua: cria a linha se faltar (sem
 * corrida: `ON CONFLICT DO NOTHING`, com a coleta diária devida agora, como na coleta) e grava
 * `latest` só onde ele é mais novo.
 */
export async function markNativeSeen(
  tx: TenantTx,
  accountId: string,
  locationId: string,
  latest: Date,
): Promise<void> {
  await tx.metricSync.createMany({
    data: [{ accountId, locationId, nextRunAt: new Date(), nativeSeenAt: latest }],
    skipDuplicates: true,
  });
  await tx.metricSync.updateMany({
    where: { accountId, OR: [{ nativeSeenAt: null }, { nativeSeenAt: { lt: latest } }] },
    data: { nativeSeenAt: latest },
  });
}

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

/**
 * Capas importadas de um post nativo que saiu do CRM (spec 15, HIS-02.4): a ligação com o post sai
 * e o asset volta a `PENDING`, então a limpeza diária dos uploads não confirmados (FND-09.5) apaga a
 * linha e o objeto no storage, com as novas tentativas da fila `media`. Só capas importadas
 * (`imported = true`); mídia enviada por alguém nunca é tocada.
 */
export async function releaseImportedCovers(tx: TenantTx, postId: string): Promise<number> {
  const media = await tx.postMedia.findMany({
    where: { postId, asset: { imported: true } },
    select: { assetId: true },
  });
  if (media.length === 0) return 0;
  const assetIds = media.map((m) => m.assetId);
  await tx.postMedia.deleteMany({ where: { postId, assetId: { in: assetIds } } });
  const { count } = await tx.asset.updateMany({
    where: { id: { in: assetIds }, imported: true, usedIn: { none: {} } },
    data: { status: 'PENDING' },
  });
  return count;
}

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
