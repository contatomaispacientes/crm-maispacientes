import {
  can,
  type CreatePostInput,
  DEFAULT_IMPORT_FORMAT,
  fromZonedParts,
  type ImportColumn,
  type ImportCommitInput,
  type ImportCommitResponse,
  type ImportListResponse,
  type ImportPreviewResponse,
  type ImportPreviewRow,
  type ImportRowError,
  type ImportRowInput,
  IMPORTS_LIST_LIMIT,
  type ImportUndoResponse,
  normalizeAccountName,
  parseImportDateTime,
  parseImportFormat,
  type PostFormat,
  type PostTargetStatus,
  type SocialPlatform,
  splitImportAccounts,
  validateComment,
  validateTarget,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { forbidden } from '../posts/posts.errors';
import { PostsService } from '../posts/posts.service';
import { importAlreadyUndone, importInvalidRows, importNotFound } from './imports.errors';

/** Destinos que ainda não saíram: o post inteiro pode ser apagado ao desfazer (LOP-04.6, seção 3.4). */
const NOT_SENT: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD', 'CANCELED']);
/** O que precisa ser cancelado antes de apagar pelo fluxo de `remove` (AGE-04.5). */
const NEEDS_CANCEL: ReadonlySet<PostTargetStatus> = new Set(['SCHEDULED', 'ON_HOLD']);

/** Posts criados ao mesmo tempo no commit: cabe no pool de conexões da api com folga. */
const CREATE_CONCURRENCY = 4;

/**
 * Roda `fn` em cada item com no máximo `limit` ao mesmo tempo. Com um erro, não começa outros,
 * espera os que estão em andamento e lança o primeiro erro.
 */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (!failure && next < items.length) {
      const index = next++;
      try {
        await fn(items[index]!, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
}

const FORMAT_HINT = 'Formato não aceito. Use foto, carrossel, reel, texto, link ou video';

interface ImportAccount {
  id: string;
  platform: SocialPlatform;
  name: string;
  username: string | null;
}

/** Linha validada: o que o preview mostra e, se `ok`, o que o commit cria. */
interface CheckedRow extends ImportPreviewRow {
  /** Formato de cada conta encontrada (o da célula ou o padrão da rede). */
  targets: { accountId: string; format: PostFormat }[];
}

/**
 * Importação de posts por CSV (spec 06, seção 3.5; LOP-04.2–04.6). O arquivo é lido no web; aqui
 * chegam as linhas cruas. A legenda e o comentário nunca vão para log nem auditoria. A auditoria
 * é a de cada post (`post.created`, `post.scheduled`, `post.canceled`, `post.deleted`), gravada
 * pelo `PostsService`; a importação em si fica em `post_imports` (quem, quando, contagens).
 */
@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly posts: PostsService,
  ) {}

  /** LOP-04.2: o resultado da validação de cada linha, com o erro em pt-BR por campo. */
  async preview(locationId: string, rows: ImportRowInput[]): Promise<ImportPreviewResponse> {
    const checked = await this.check(locationId, rows);
    return { rows: checked.map(toPreview) };
  }

  /** LOP-04.4, LOP-04.5: revalida; com tudo válido, um post por linha, ligado à importação. */
  async commit(locationId: string, userId: string, input: ImportCommitInput): Promise<ImportCommitResponse> {
    if (input.mode === 'SCHEDULE_READY' && !canPublish()) throw forbidden();
    const checked = await this.check(locationId, input.rows);
    const invalid = checked.filter((row) => !row.ok);
    if (invalid.length > 0) throw importInvalidRows(invalid.map(toPreview));

    const record = await this.prisma.db.postImport.create({
      data: {
        locationId,
        fileName: input.fileName,
        mode: input.mode,
        rowCount: input.rows.length,
        createdCount: 0,
        scheduledCount: 0,
        createdBy: userId,
      },
      select: { id: true },
    });

    // Posição da linha → post criado; a ordem do arquivo vale para agendar.
    const created: (string | undefined)[] = [];
    const createdIds = () => created.filter((id): id is string => id !== undefined);
    let scheduled = 0;
    const byLine = new Map(input.rows.map((row) => [row.line, row]));
    try {
      // Rascunhos são independentes entre si: alguns por vez (LOP-NF2).
      await eachLimited(checked, CREATE_CONCURRENCY, async (row, index) => {
        const raw = byLine.get(row.line)!;
        const body: CreatePostInput = {
          caption: raw.caption,
          firstComment: raw.firstComment.trim() === '' ? null : raw.firstComment,
          plannedAt: row.at,
          mediaAssetIds: [],
          targets: row.targets.map(({ accountId, format }) => ({
            accountId,
            format,
            captionOverride: null,
            firstCommentOverride: null,
            options: {},
          })),
        };
        created[index] = (await this.posts.create(locationId, userId, body)).id;
      });
      // Agendar um por vez, na ordem do arquivo: o limite diário de cada conta é contado no banco.
      if (input.mode === 'SCHEDULE_READY') {
        for (const [index, row] of checked.entries()) {
          try {
            await this.posts.schedule(locationId, created[index]!, { at: row.at! });
            scheduled += 1;
          } catch (error) {
            // LOP-04.4: o que não passa nas regras das redes fica rascunho.
            if (!(error instanceof DomainException)) throw error;
          }
        }
      }
    } finally {
      // Mesmo se algo inesperado parar no meio, o que foi criado fica ligado à importação (desfazer).
      const ids = createdIds();
      await this.prisma.tenantTransaction(async (tx) => {
        if (ids.length > 0) {
          await tx.post.updateMany({ where: { id: { in: ids }, locationId }, data: { importId: record.id } });
        }
        await tx.postImport.update({
          where: { id: record.id },
          data: { createdCount: ids.length, scheduledCount: scheduled },
        });
      });
    }
    const count = createdIds().length;
    return { importId: record.id, created: count, scheduled, drafts: count - scheduled };
  }

  /** LOP-04.5: as 20 mais recentes. */
  async list(locationId: string): Promise<ImportListResponse> {
    const rows = await this.prisma.db.postImport.findMany({
      where: { locationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: IMPORTS_LIST_LIMIT,
      include: { creator: { select: { id: true, name: true } } },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        fileName: row.fileName,
        mode: row.mode,
        rowCount: row.rowCount,
        createdCount: row.createdCount,
        scheduledCount: row.scheduledCount,
        createdBy: row.creator,
        createdAt: row.createdAt.toISOString(),
        undoneAt: row.undoneAt?.toISOString() ?? null,
      })),
    };
  }

  /**
   * LOP-04.6: apaga, pelo fluxo de `remove` (cancelando antes o que estava agendado), os posts cujos
   * destinos ainda não saíram; os outros ficam e são contados.
   */
  async undo(locationId: string, importId: string): Promise<ImportUndoResponse> {
    const record = await this.prisma.db.postImport.findFirst({
      where: { id: importId, locationId },
      select: { id: true, undoneAt: true },
    });
    if (!record) throw importNotFound();
    if (record.undoneAt) throw importAlreadyUndone();

    const posts = await this.prisma.db.post.findMany({
      where: { importId, locationId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, targets: { select: { status: true } } },
    });
    const removable = posts.filter((post) => post.targets.every((t) => NOT_SENT.has(t.status)));
    // Como no apagar de um post: EDITOR só mexe em rascunho (AGE-01.4); nada muda se faltar permissão.
    if (!canPublish() && removable.some((post) => post.targets.some((t) => t.status !== 'DRAFT'))) {
      throw forbidden();
    }

    // Marca antes de apagar: dois pedidos ao mesmo tempo não desfazem duas vezes.
    const claimed = await this.prisma.db.postImport.updateMany({
      where: { id: importId, locationId, undoneAt: null },
      data: { undoneAt: new Date() },
    });
    if (claimed.count === 0) throw importAlreadyUndone();

    let removed = 0;
    for (const post of removable) {
      try {
        if (post.targets.some((t) => NEEDS_CANCEL.has(t.status))) {
          await this.posts.applyCancel(locationId, post.id);
        }
        await this.posts.remove(locationId, post.id);
        removed += 1;
      } catch (error) {
        // Saiu para publicação entre a leitura e a trava: fica, como os já enviados.
        if (!(error instanceof DomainException)) throw error;
      }
    }
    return { removed, kept: posts.length - removed };
  }

  /** Validação de cada linha (LOP-04.2), com as contas e o fuso da sub-conta. */
  private async check(locationId: string, rows: ImportRowInput[]): Promise<CheckedRow[]> {
    const [location, accounts] = await Promise.all([
      this.prisma.db.location.findFirstOrThrow({ where: { id: locationId }, select: { timezone: true } }),
      this.prisma.db.socialAccount.findMany({
        where: { locationId, status: { not: 'DISCONNECTED' } },
        select: { id: true, platform: true, name: true, username: true },
      }),
    ]);
    const lookup = accountLookup(accounts);
    const now = Date.now();
    return rows.map((row) => checkRow(row, location.timezone, lookup, now));
  }
}

/** Contas por nome e por @usuário normalizados; a mesma chave pode levar a mais de uma conta. */
function accountLookup(accounts: ImportAccount[]) {
  const byKey = new Map<string, Map<string, ImportAccount>>();
  const add = (key: string, account: ImportAccount) => {
    if (key === '') return;
    const found = byKey.get(key) ?? new Map<string, ImportAccount>();
    found.set(account.id, account);
    byKey.set(key, found);
  };
  for (const account of accounts) {
    add(normalizeAccountName(account.name), account);
    if (account.username) add(normalizeAccountName(account.username.replace(/^@+/, '')), account);
  }
  return (value: string) => [...(byKey.get(normalizeAccountName(value))?.values() ?? [])];
}

function checkRow(
  row: ImportRowInput,
  timeZone: string,
  lookup: (value: string) => ImportAccount[],
  now: number,
): CheckedRow {
  const errors: ImportRowError[] = [];
  const seen = new Set<string>();
  const fail = (field: ImportColumn, message: string) => {
    const key = `${field}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    errors.push({ field, message });
  };

  // Data e hora: cada uma conferida sozinha, para o erro cair no campo certo.
  let at: string | null = null;
  const dateOk = parseImportDateTime(row.date, '00:00') !== null;
  const timeOk = parseImportDateTime('01/01/2000', row.time) !== null;
  if (!dateOk) fail('date', 'Data inválida. Use DD/MM/AAAA, por exemplo 20/01/2027');
  if (!timeOk) fail('time', 'Hora inválida. Use HH:MM, por exemplo 09:00');
  const wall = dateOk && timeOk ? parseImportDateTime(row.date, row.time) : null;
  if (wall) {
    const instant = fromZonedParts(wall, timeZone);
    if (instant.getTime() <= now) fail('date', 'Essa data e hora já passaram. Use um horário futuro');
    else at = instant.toISOString();
  }

  // Contas: ao menos uma, cada nome levando a exatamente uma conta conectada.
  const found = new Map<string, ImportAccount>();
  const names = splitImportAccounts(row.accounts);
  if (names.length === 0) fail('accounts', 'Informe ao menos uma conta');
  for (const name of names) {
    const matches = lookup(name);
    if (matches.length === 0) fail('accounts', `Conta "${name}" não encontrada entre as conectadas`);
    else if (matches.length > 1)
      fail('accounts', `"${name}" corresponde a mais de uma conta. Use o @usuário`);
    else found.set(matches[0]!.id, matches[0]!);
  }

  // Formato, legenda e comentário por rede (as regras de mídia e de opções ficam para o agendar).
  const parsed = parseImportFormat(row.format);
  if (parsed === undefined) fail('format', FORMAT_HINT);
  const targets: CheckedRow['targets'] = [];
  for (const account of found.values()) {
    const format = parsed ?? DEFAULT_IMPORT_FORMAT[account.platform];
    targets.push({ accountId: account.id, format });
    if (parsed === undefined) continue;
    for (const issue of validateTarget({
      platform: account.platform,
      format,
      caption: row.caption,
      media: [],
      options: {},
    })) {
      if (issue.code === 'FORMAT_NOT_SUPPORTED') fail('format', issue.message);
      else if (issue.field === 'caption' && issue.code !== 'CAPTION_REQUIRED') fail('caption', issue.message);
    }
    for (const issue of validateComment(account.platform, row.firstComment)) {
      fail('firstComment', issue.message);
    }
  }

  return {
    line: row.line,
    ok: errors.length === 0,
    errors,
    at,
    accountIds: [...found.keys()],
    format: parsed ?? null,
    targets,
  };
}

const toPreview = ({ targets: _targets, ...row }: CheckedRow): ImportPreviewRow => row;

/** POSTS_PUBLISH no papel efetivo da sub-conta (a rota só exigiu POSTS_EDIT). */
function canPublish(): boolean {
  const { agencyRole, locationRole } = tenantContext.get();
  return !!agencyRole && can({ agencyRole, locationRole }, 'POSTS_PUBLISH');
}
