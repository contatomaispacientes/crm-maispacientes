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
  LABEL_NAME_MAX,
  labelKey,
  normalizeAccountName,
  parseImportDateTime,
  parseImportFormat,
  type PostFormat,
  type PostTargetStatus,
  type SocialPlatform,
  splitImportAccounts,
  splitImportTags,
  TAGS_PER_POST_MAX,
  TAGS_PER_POST_MESSAGE,
  validateComment,
  validateTarget,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { DispatchService } from '../posts/dispatch.service';
import { forbidden } from '../posts/posts.errors';
import { PostsService } from '../posts/posts.service';
import { resolveTagNames } from '../labels/label-store';
import { importAlreadyUndone, importInvalidRows, importNotFound } from './imports.errors';

/** Destinos que ainda não saíram: o post inteiro pode ser apagado ao desfazer (LOP-04.6, seção 3.4). */
const NOT_SENT: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD', 'CANCELED']);
/** Com algum destino nestes estados, os vivos são cancelados antes de apagar (AGE-04.5). */
const NEEDS_CANCEL: ReadonlySet<PostTargetStatus> = new Set(['SCHEDULED', 'ON_HOLD']);
/** Os destinos vivos que o cancelar leva a `CANCELED` (como `applyCancel`). */
const CANCELABLE: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD']);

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
  /** Categoria ativa casada pelo nome (CAT-03.4); `null` sem categoria. */
  categoryId: string | null;
  /** Tags da célula, sem `#` e sem repetir; criadas no commit se faltarem. */
  tagNames: string[];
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
    private readonly dispatch: DispatchService,
    private readonly audit: AuditService,
  ) {}

  /** LOP-04.2: o resultado da validação de cada linha, com o erro em pt-BR por campo. */
  async preview(locationId: string, rows: ImportRowInput[]): Promise<ImportPreviewResponse> {
    const checked = await this.check(locationId, rows);
    return { rows: checked.map(toPreview) };
  }

  /**
   * LOP-04.4, LOP-04.5: revalida; com tudo válido, um post por linha, ligado à importação assim que
   * nasce (o desfazer o enxerga mesmo com o commit em andamento). Se a importação for desfeita no
   * meio, para: o post que nasceu depois do desfazer é apagado e as contagens ficam com o que restou.
   */
  async commit(locationId: string, userId: string, input: ImportCommitInput): Promise<ImportCommitResponse> {
    if (input.mode === 'SCHEDULE_READY' && !canPublish()) throw forbidden();
    const checked = await this.check(locationId, input.rows);
    const invalid = checked.filter((row) => !row.ok);
    if (invalid.length > 0) throw importInvalidRows(invalid.map(toPreview));

    // CAT-03.4: as tags que faltam nascem antes dos posts (no commit, não na prévia), dentro do teto.
    const tagIdOf = await this.resolveTags(locationId, checked);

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

    // Posição da linha → post criado e ligado; a ordem do arquivo vale para agendar.
    const created: (string | undefined)[] = [];
    const createdIds = () => created.filter((id): id is string => id !== undefined);
    let scheduled = 0;
    let stopped = false;
    try {
      // Rascunhos são independentes entre si: alguns por vez (LOP-NF2).
      await eachLimited(checked, CREATE_CONCURRENCY, async (row, index) => {
        if (stopped || (await this.isUndone(locationId, record.id))) {
          stopped = true;
          return;
        }
        // O schema garante uma linha por número; a linha crua é a da mesma posição.
        const raw = input.rows[index]!;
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
          categoryId: row.categoryId,
          tagIds: [...new Set(row.tagNames.map((name) => tagIdOf.get(labelKey(name))!))],
        };
        const postId = (await this.posts.create(locationId, userId, body)).id;
        if (await this.link(locationId, record.id, postId)) {
          created[index] = postId;
          return;
        }
        // Desfeita entre a criação e a ligação: o rascunho não fica solto.
        stopped = true;
        await this.posts.remove(locationId, postId);
      });
      // Agendar um por vez, na ordem do arquivo: o limite diário de cada conta é contado no banco.
      if (input.mode === 'SCHEDULE_READY') {
        for (const [index, row] of checked.entries()) {
          const postId = created[index];
          if (!postId) continue;
          if (await this.isUndone(locationId, record.id)) break;
          try {
            await this.posts.schedule(locationId, postId, { at: row.at! });
            scheduled += 1;
          } catch (error) {
            // LOP-04.4: o que não passa nas regras das redes fica rascunho (ou já foi desfeito).
            if (!(error instanceof DomainException)) throw error;
          }
        }
      }
    } finally {
      await this.prisma.db.postImport.update({
        where: { id: record.id },
        data: { createdCount: createdIds().length, scheduledCount: scheduled },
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
   * LOP-04.6: apaga os posts cujos destinos ainda não saíram; os outros ficam e são contados. A
   * importação é reivindicada (`undone_at`) de forma atômica antes de apagar, para dois pedidos não
   * desfazerem juntos e o commit em andamento parar; um erro inesperado no meio devolve a
   * reivindicação, para o pedido poder ser repetido (o que já foi apagado não volta).
   */
  async undo(locationId: string, importId: string): Promise<ImportUndoResponse> {
    const record = await this.prisma.db.postImport.findFirst({
      where: { id: importId, locationId },
      select: { id: true, undoneAt: true },
    });
    if (!record) throw importNotFound();
    if (record.undoneAt) throw importAlreadyUndone();

    // Como no apagar de um post: EDITOR só mexe em rascunho (AGE-01.4); nada muda se faltar permissão.
    const editorOnly = !canPublish();
    if (editorOnly) {
      const posts = await this.livePosts(locationId, importId);
      const blocked = posts.some(
        (post) =>
          post.targets.every((t) => NOT_SENT.has(t.status)) && post.targets.some((t) => t.status !== 'DRAFT'),
      );
      if (blocked) throw forbidden();
    }

    const claimed = await this.prisma.db.postImport.updateMany({
      where: { id: importId, locationId, undoneAt: null },
      data: { undoneAt: new Date() },
    });
    if (claimed.count === 0) throw importAlreadyUndone();

    let removed = 0;
    let kept = 0;
    try {
      // Lido depois da reivindicação: o commit em andamento não liga mais nenhum post.
      for (const post of await this.livePosts(locationId, importId)) {
        const result = await this.undoPost(locationId, post.id, editorOnly);
        if (result === 'REMOVED') removed += 1;
        else if (result === 'KEPT') kept += 1;
      }
    } catch (error) {
      await this.prisma.db.postImport.updateMany({
        where: { id: importId, locationId },
        data: { undoneAt: null },
      });
      throw error;
    }
    return { removed, kept };
  }

  /**
   * Um post do desfazer, numa transação: trava o post e os destinos (a ordem de `lockPost`, que o
   * dispatcher espera), reconfere que nada saiu e só então cancela o que estava vivo e apaga (lógico),
   * como `applyCancel` + `remove`. O preparado é descartado depois do commit.
   */
  private async undoPost(
    locationId: string,
    postId: string,
    editorOnly: boolean,
  ): Promise<'REMOVED' | 'KEPT' | 'GONE'> {
    const { result, discards } = await this.prisma.tenantTransaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM posts
        WHERE id = ${postId}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
          AND NOT is_series_template
        FOR UPDATE`;
      if (rows.length === 0) return { result: 'GONE' as const, discards: [] };
      const targets = await tx.$queryRaw<{ id: string; status: PostTargetStatus }[]>`
        SELECT id, status::text AS status FROM post_targets
        WHERE post_id = ${postId}::uuid AND location_id = ${locationId}::uuid
        FOR UPDATE`;
      const sent = !targets.every((t) => NOT_SENT.has(t.status));
      // EDITOR: um post agendado depois da conferência de permissão também fica.
      if (sent || (editorOnly && targets.some((t) => t.status !== 'DRAFT'))) {
        return { result: 'KEPT' as const, discards: [] };
      }
      const now = new Date();
      if (targets.some((t) => NEEDS_CANCEL.has(t.status))) {
        const toCancel = targets.filter((t) => CANCELABLE.has(t.status)).map((t) => t.id);
        await tx.postTarget.updateMany({
          where: { id: { in: toCancel }, locationId, status: { in: [...CANCELABLE] } },
          data: { status: 'CANCELED', statusChangedAt: now },
        });
        await this.audit.record(
          { action: 'post.canceled', entity: 'post', entityId: postId, data: { targets: toCancel } },
          tx,
        );
      }
      await tx.post.update({ where: { id: postId }, data: { deletedAt: now } });
      await this.audit.record(
        {
          action: 'post.deleted',
          entity: 'post',
          entityId: postId,
          data: { targets: targets.map((t) => ({ id: t.id, status: t.status })) },
        },
        tx,
      );
      return { result: 'REMOVED' as const, discards: await this.dispatch.takePrepared(tx, postId) };
    });
    await this.dispatch.discard(discards);
    return result;
  }

  private livePosts(locationId: string, importId: string) {
    return this.prisma.db.post.findMany({
      where: { importId, locationId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, targets: { select: { status: true } } },
    });
  }

  /** As tags de todas as linhas, criando as que faltam numa transação só; chave → id. */
  private async resolveTags(locationId: string, rows: CheckedRow[]): Promise<Map<string, string>> {
    const names = rows.flatMap((row) => row.tagNames);
    if (names.length === 0) return new Map();
    return this.prisma.tenantTransaction(async (tx) => {
      const { created, byKey } = await resolveTagNames(tx, locationId, names);
      for (const tag of created) {
        await this.audit.record({ action: 'tag.created', entity: 'tag', entityId: tag.id }, tx);
      }
      // Pela `name_key` gravada: a mesma chave de `labelKey(name)` com que cada linha é casada.
      return new Map([...byKey].map(([key, tag]) => [key, tag.id]));
    });
  }

  private async isUndone(locationId: string, importId: string): Promise<boolean> {
    const record = await this.prisma.db.postImport.findFirst({
      where: { id: importId, locationId },
      select: { undoneAt: true },
    });
    return !record || record.undoneAt !== null;
  }

  /**
   * Liga o post à importação se ela não foi desfeita. A trava compartilhada na importação faz o
   * desfazer (que a atualiza) esperar a ligação, ou a ligação ver a importação já desfeita.
   */
  private link(locationId: string, importId: string, postId: string): Promise<boolean> {
    return this.prisma.tenantTransaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ undone_at: Date | null }[]>`
        SELECT undone_at FROM post_imports
        WHERE id = ${importId}::uuid AND location_id = ${locationId}::uuid
        FOR SHARE`;
      if (!row || row.undone_at !== null) return false;
      await tx.post.updateMany({ where: { id: postId, locationId }, data: { importId } });
      return true;
    });
  }

  /** Validação de cada linha (LOP-04.2), com as contas e o fuso da sub-conta. */
  private async check(locationId: string, rows: ImportRowInput[]): Promise<CheckedRow[]> {
    const [location, accounts, categories] = await Promise.all([
      this.prisma.db.location.findFirstOrThrow({ where: { id: locationId }, select: { timezone: true } }),
      this.prisma.db.socialAccount.findMany({
        where: { locationId, status: { not: 'DISCONNECTED' } },
        select: { id: true, platform: true, name: true, username: true },
      }),
      // CAT-03.4: só as categorias ativas casam.
      this.prisma.db.postCategory.findMany({
        where: { locationId, archivedAt: null },
        select: { id: true, nameKey: true },
      }),
    ]);
    const lookup = accountLookup(accounts);
    const categoryOf = new Map(categories.map((c) => [c.nameKey, c.id]));
    const now = Date.now();
    return rows.map((row) => checkRow(row, location.timezone, lookup, categoryOf, now));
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
  categoryOf: ReadonlyMap<string, string>,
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

  // Categoria e tags (CAT-03.4): a categoria precisa existir e estar ativa; as tags são criadas.
  let categoryId: string | null = null;
  const category = row.category.trim();
  if (category !== '') {
    categoryId = categoryOf.get(labelKey(category)) ?? null;
    if (!categoryId) fail('category', `Categoria "${category}" não encontrada entre as ativas`);
  }
  const tagNames = splitImportTags(row.tags);
  if (tagNames.length > TAGS_PER_POST_MAX) fail('tags', TAGS_PER_POST_MESSAGE);
  for (const name of tagNames) {
    if (name.length > LABEL_NAME_MAX) {
      fail(
        'tags',
        `A tag "${[...name].slice(0, LABEL_NAME_MAX).join('')}…" passa de ${LABEL_NAME_MAX} caracteres`,
      );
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
    categoryId,
    tagNames,
  };
}

const toPreview = ({
  targets: _targets,
  categoryId: _category,
  tagNames: _tags,
  ...row
}: CheckedRow): ImportPreviewRow => row;

/** POSTS_PUBLISH no papel efetivo da sub-conta (a rota só exigiu POSTS_EDIT). */
function canPublish(): boolean {
  const { agencyRole, locationRole } = tenantContext.get();
  return !!agencyRole && can({ agencyRole, locationRole }, 'POSTS_PUBLISH');
}
