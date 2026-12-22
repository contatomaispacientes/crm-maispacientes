import {
  addDays,
  CALENDAR_MAX_DAYS,
  CalendarQuery,
  type CalendarItem,
  CreatePostBody,
  MCP_MEDIA_KIND,
  MCP_MEDIA_PAGE_SIZE,
  MCP_SCHEDULE_LEAD_MINUTES,
  MCP_SCHEDULE_PERMISSION,
  mcpEditToUpdate,
  type McpApagarPostArgsInput,
  type McpCalendarioItemOutData,
  type McpContaOutData,
  type McpCriarPostArgsInput,
  type McpEditarPostArgsInput,
  type McpEnviarMidiaArgsInput,
  type McpListarMidiaArgsInput,
  type McpLoteOutData,
  type McpMelhoresHorariosArgsInput,
  type McpMidiaOutData,
  mcpNetworkRules,
  mcpPostInClientApproval,
  McpPostInput,
  type McpPostInputData,
  type McpPostOutData,
  mcpPostToCreateBody,
  mcpPostUrl,
  mcpScheduleTooSoon,
  type McpSubcontaOutData,
  type McpToolErrorData,
  type McpVerCalendarioArgsInput,
  type PostDetail,
  type PostStatus,
  UpdatePostBody,
  zonedParts,
} from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { SocialPlatform } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { BestTimesService } from '../best-times/best-times.service';
import { AccountsService } from '../connections/accounts.service';
import { changePostLabels, resolveTagNames } from '../labels/label-store';
import { LabelsService } from '../labels/labels.service';
import { AssetsService } from '../media/assets.service';
import { CalendarService } from '../posts/calendar.service';
import { assertNotNative } from '../posts/posts.errors';
import { PostsService } from '../posts/posts.service';
import { McpToolFailure, toMcpToolError } from './mcp-errors';
import { McpMediaService } from './mcp-media.service';
import { type McpCall, mcpCan, type McpLocation, McpTenant } from './mcp-tenant';

/** Rascunho ou agendado (inclusive retido): o que o conector edita e apaga (MCP-03.6, MCP-03.7). */
const OPEN_POST_STATUSES: ReadonlySet<PostStatus> = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD']);
/** Códigos que, em editar/apagar, querem dizer "o post já saiu ou está saindo". */
const LOCKED_CODES = new Set(['POST_LOCKED', 'POST_NOT_DELETABLE']);

const ADD_ACCOUNT_TOO_SOON = `Este post sai em menos de ${MCP_SCHEDULE_LEAD_MINUTES} minutos (ou o horário já passou). Para incluir outra conta, reagende antes para pelo menos ${MCP_SCHEDULE_LEAD_MINUTES} minutos daqui.`;

/** Alguma conta do pedido ainda não é destino do post (nem cancelado). */
function addsAccounts(post: PostDetail, contas: readonly { conta_id: string }[]): boolean {
  const known = new Set(post.targets.map((target) => target.accountId));
  return contas.some((conta) => !known.has(conta.conta_id));
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Instante → data e hora locais (`AAAA-MM-DD`, `HH:MM`) no fuso da sub-conta. */
function localParts(instant: Date | string, timeZone: string): { data: string; hora: string } {
  const parts = zonedParts(new Date(instant), timeZone);
  return {
    data: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    hora: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

/**
 * As doze ferramentas do conector (spec 14, seção 3.4). Nenhuma regra de negócio nova: cada uma
 * entra no tenant pelo `McpTenant` e chama os services da tela; aqui só se traduzem argumentos,
 * respostas e erros.
 */
@Injectable()
export class McpToolsService {
  constructor(
    private readonly tenant: McpTenant,
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly posts: PostsService,
    private readonly calendar: CalendarService,
    private readonly assets: AssetsService,
    private readonly accounts: AccountsService,
    private readonly labels: LabelsService,
    private readonly bestTimes: BestTimesService,
    private readonly media: McpMediaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ------------------------------------------------------------------------------------------
  // Leitura (MCP-02)
  // ------------------------------------------------------------------------------------------

  /** MCP-02.1: sub-contas ativas da agência, com as redes conectadas de cada uma. */
  listarSubcontas(call: McpCall): Promise<{ subcontas: McpSubcontaOutData[] }> {
    return this.tenant.agency(call, () =>
      this.prisma.tenantTransaction(async (tx) => {
        const locations = await tx.location.findMany({
          where: { agencyId: call.identity.agencyId, status: 'ACTIVE' },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true, timezone: true, approvalMode: true },
        });
        const subcontas: McpSubcontaOutData[] = [];
        for (const location of locations) {
          // As contas são classe Tenant: a transação troca de sub-conta a cada leitura.
          await tx.$executeRaw`SELECT set_config('app.location_id', ${location.id}, true)`;
          const accounts = await tx.socialAccount.findMany({
            where: { locationId: location.id, status: { not: 'DISCONNECTED' } },
            distinct: ['platform'],
            select: { platform: true },
          });
          subcontas.push({
            id: location.id,
            nome: location.name,
            fuso: location.timezone,
            modo_aprovacao: location.approvalMode,
            redes_conectadas: sortPlatforms(accounts.map((account) => account.platform)),
          });
        }
        return { subcontas };
      }),
    );
  }

  /** MCP-02.2 */
  listarContas(call: McpCall, locationId: string): Promise<{ contas: McpContaOutData[] }> {
    return this.tenant.enter(call, locationId, 'SOCIAL_ACCOUNTS_VIEW', async (location) => {
      const list = await this.accounts.list(location.id);
      return {
        contas: list.map((account) => ({
          id: account.id,
          rede: account.platform,
          tipo: account.type,
          nome: account.name,
          usuario: account.username ?? null,
          status: account.status,
          pode_receber_posts: account.status === 'ACTIVE',
        })),
      };
    });
  }

  /** MCP-02.3: só arquivos prontos (`READY`), como a biblioteca da tela. */
  listarMidia(call: McpCall, args: McpListarMidiaArgsInput) {
    return this.tenant.enter(call, args.subconta_id, 'MEDIA_VIEW', async (location) => {
      const page = await this.assets.list(location.id, {
        page: args.pagina,
        pageSize: MCP_MEDIA_PAGE_SIZE,
        kind: args.tipo ? MCP_MEDIA_KIND[args.tipo] : undefined,
        search: args.busca || undefined,
        sort: 'created_desc',
      });
      const midias: McpMidiaOutData[] = page.items
        .filter((asset) => asset.kind !== 'DOCUMENT')
        .map((asset) => ({
          id: asset.id,
          nome: asset.fileName,
          tipo: asset.kind === 'VIDEO' ? 'VIDEO' : 'IMAGEM',
          mime: asset.mime,
          largura: asset.width,
          altura: asset.height,
          duracao_s: asset.durationMs === null ? null : Math.round(asset.durationMs / 100) / 10,
          tamanho_bytes: asset.sizeBytes,
          criada_em: asset.createdAt,
        }));
      return {
        midias,
        pagina: page.page,
        total: page.total,
        tem_mais: page.page * page.pageSize < page.total,
      };
    });
  }

  /** MCP-02.4: categorias ativas e todas as tags. */
  listarCategoriasETags(call: McpCall, locationId: string) {
    return this.tenant.enter(call, locationId, 'POSTS_VIEW', async (location) => {
      const [categories, tags] = [
        await this.labels.listCategories(location.id),
        await this.labels.listTags(location.id),
      ];
      return {
        categorias: categories.items
          .filter((category) => !category.archived)
          .map((category) => ({ id: category.id, nome: category.name, cor: category.color })),
        tags: tags.items.map((tag) => ({ id: tag.id, nome: tag.name })),
      };
    });
  }

  /**
   * MCP-02.5: até 62 dias. A consulta da tela aceita 42; janelas maiores viram duas consultas
   * (sem mudar o limite da rota), com os mesmos filtros e sem modelos ocultos nem apagados.
   */
  verCalendario(call: McpCall, args: McpVerCalendarioArgsInput) {
    return this.tenant.enter(call, args.subconta_id, 'POSTS_VIEW', async (location) => {
      const items = new Map<string, CalendarItem>();
      let truncado = false;
      for (let from = args.de; from <= args.ate; from = addDays(from, CALENDAR_MAX_DAYS)) {
        const last = addDays(from, CALENDAR_MAX_DAYS - 1);
        const to = last < args.ate ? last : args.ate;
        const page = await this.calendar.query(location.id, CalendarQuery.parse({ from, to }));
        truncado ||= page.truncated;
        for (const item of page.items) items.set(item.id, item);
      }
      const versions = new Map(
        (
          await this.prisma.db.post.findMany({
            where: { id: { in: [...items.keys()] }, locationId: location.id },
            select: { id: true, version: true },
          })
        ).map((post) => [post.id, post.version]),
      );
      const posts: McpCalendarioItemOutData[] = [...items.values()]
        .sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1))
        .map((item) => ({
          id: item.id,
          versao: versions.get(item.id) ?? 1,
          ...localParts(item.at, location.timezone),
          agendado: !item.isPlanned,
          redes: sortPlatforms(item.targets.map((target) => target.platform)),
          status: item.status,
          aprovacao: item.approvalStatus,
          legenda_inicio: item.captionPreview,
          categoria: item.labels?.category?.name ?? null,
          tags: item.labels?.tags.map((tag) => tag.name) ?? [],
          link: mcpPostUrl(this.env.APP_URL, location.id, item.id),
        }));
      return { fuso: location.timezone, posts, truncado };
    });
  }

  /** MCP-02.6: o mesmo cálculo do modal de agendar (LOP-01). */
  melhoresHorarios(call: McpCall, args: McpMelhoresHorariosArgsInput) {
    return this.tenant.enter(call, args.subconta_id, 'METRICS_VIEW', async (location) => {
      const result = await this.bestTimes.suggest(location.id, args.contas);
      return {
        fuso: location.timezone,
        horarios: result.slots.map((slot) => ({
          ...localParts(slot.at, location.timezone),
          instante: slot.at,
        })),
        base: result.accounts.map((account) => ({
          conta_id: account.accountId,
          fonte: account.source === 'HISTORY' ? ('HISTORICO' as const) : ('PADRAO' as const),
          posts: account.postCount,
        })),
      };
    });
  }

  /** MCP-02.7: os limites da validação, só das redes conectadas. */
  regrasDasRedes(call: McpCall, locationId: string) {
    return this.tenant.enter(call, locationId, 'SOCIAL_ACCOUNTS_VIEW', async (location) => {
      const accounts = await this.prisma.db.socialAccount.findMany({
        where: { locationId: location.id, status: { not: 'DISCONNECTED' } },
        distinct: ['platform'],
        select: { platform: true },
      });
      return { redes: mcpNetworkRules(accounts.map((account) => account.platform)) };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Escrita (MCP-03)
  // ------------------------------------------------------------------------------------------

  /** MCP-03.0 */
  enviarMidia(call: McpCall, args: McpEnviarMidiaArgsInput) {
    return this.tenant.enter(call, args.subconta_id, 'MEDIA_UPLOAD', async (location) => {
      const asset = await this.media.upload(location.id, call.identity.userId, args);
      return {
        midia_id: asset.id,
        nome: asset.fileName,
        tipo: asset.kind === 'VIDEO' ? ('VIDEO' as const) : ('IMAGEM' as const),
        largura: asset.width,
        altura: asset.height,
        duracao_s: asset.durationMs === null ? null : Math.round(asset.durationMs / 100) / 10,
        tamanho_bytes: asset.sizeBytes,
      };
    });
  }

  /** MCP-03.1–03.3, MCP-03.5 */
  criarPost(call: McpCall, args: McpCriarPostArgsInput): Promise<McpPostOutData> {
    const { subconta_id: locationId, ...input } = args;
    return this.tenant.enter(call, locationId, 'POSTS_EDIT', (location, role) =>
      this.createOne(call, location, role, input),
    );
  }

  /** MCP-03.4: cada item validado e criado sozinho; os recusados voltam com o índice. */
  criarPostsEmLote(call: McpCall, locationId: string, items: unknown[]): Promise<McpLoteOutData> {
    return this.tenant.enter(call, locationId, 'POSTS_EDIT', async (location, role) => {
      const out: McpLoteOutData = { criados: [], recusados: [] };
      for (const [indice, item] of items.entries()) {
        const parsed = McpPostInput.safeParse(item);
        if (!parsed.success) {
          out.recusados.push(toMcpToolError(parsed.error, { indice })!);
          continue;
        }
        try {
          out.criados.push({ ...(await this.createOne(call, location, role, parsed.data)), indice });
        } catch (error) {
          const data = toMcpToolError(error, {
            indice,
            accountIds: parsed.data.contas.map((conta) => conta.conta_id),
          });
          if (!data) throw error;
          out.recusados.push(data);
        }
      }
      return out;
    });
  }

  private async createOne(
    call: McpCall,
    location: McpLocation,
    role: Parameters<typeof mcpCan>[0],
    input: McpPostInputData,
  ): Promise<McpPostOutData> {
    const accountIds = input.contas.map((conta) => conta.conta_id);
    try {
      if (input.modo === 'agendar' && !mcpCan(role, MCP_SCHEDULE_PERMISSION))
        throw McpToolFailure.of('FORBIDDEN');
      const converted = mcpPostToCreateBody(input, { timeZone: location.timezone, now: new Date() });
      if (!converted.ok) throw new McpToolFailure(converted.error);
      // O corpo passa pelo mesmo schema da rota do composer (padrões e limites).
      const body = CreatePostBody.parse(converted.body);
      const post = await this.posts.create(location.id, call.identity.userId, body, {
        tagNames: converted.tagNames,
      });
      return this.postOut(location, post);
    } catch (error) {
      throw asFailure(error, { accountIds });
    }
  }

  /**
   * MCP-03.6: rascunho ou agendado, com a versão (concorrência otimista do composer). Post com o
   * cliente ou aprovado por ele (modos `CLIENT` e `INTERNAL_AND_CLIENT`) é recusado.
   */
  editarPost(call: McpCall, args: McpEditarPostArgsInput): Promise<McpPostOutData> {
    return this.tenant.enter(call, args.subconta_id, 'POSTS_EDIT', async (location, role) => {
      const accountIds = args.contas?.map((conta) => conta.conta_id);
      try {
        const current = await this.posts.get(location.id, args.post_id);
        // HIS-02.7: post importado da rede é somente leitura (antes do status: ele já é publicado).
        assertNotNative({ native: current.native === true });
        if (!OPEN_POST_STATUSES.has(current.status))
          throw McpToolFailure.of('MCP_POST_NOT_EDITABLE', 'post_id');
        // Com o cliente ou aprovado por ele: a edição levaria o post (de volta) ao link do cliente.
        if (mcpPostInClientApproval(location.approvalMode, current.approvalStatus))
          throw McpToolFailure.of('MCP_POST_IN_CLIENT_APPROVAL', 'post_id');
        const scheduled = current.status !== 'DRAFT';
        if (scheduled && !mcpCan(role, MCP_SCHEDULE_PERMISSION)) throw McpToolFailure.of('FORBIDDEN');
        const { update, at, categoryId, tagNames } = mcpEditToUpdate(args, { timeZone: location.timezone });
        // Reagendar segue a regra dos 15 min do conector, conferida antes de mudar qualquer coisa.
        if (scheduled && at && mcpScheduleTooSoon(at, new Date()))
          throw McpToolFailure.of('MCP_SCHEDULE_TOO_SOON', 'hora');
        // Conta nova num post agendado entra no horário atual dele (Regra 1.7), antes de qualquer
        // reagendamento: se ele sai em menos de 15 min, ou já passou (retido), a conta nova sairia
        // na hora (MCP-03.2, MCP-03.3).
        if (scheduled && args.contas && addsAccounts(current, args.contas)) {
          const runAt = current.scheduledAt ? new Date(current.scheduledAt) : null;
          if (!runAt || mcpScheduleTooSoon(runAt, new Date())) {
            throw new McpToolFailure({
              codigo: 'MCP_SCHEDULE_TOO_SOON',
              mensagem: ADD_ACCOUNT_TOO_SOON,
              campo: 'contas',
            });
          }
        }

        // Rascunho: o novo dia e hora vão para o planejado. A versão é conferida mesmo sem conteúdo.
        const body = UpdatePostBody.parse(
          scheduled || !at ? update : { ...update, plannedAt: at.toISOString() },
        );
        await this.posts.update(location.id, args.post_id, call.identity.userId, body);
        if (categoryId !== undefined || tagNames !== undefined) {
          await this.setLabels(location.id, args.post_id, categoryId, tagNames);
        }
        if (scheduled && at) await this.posts.schedule(location.id, args.post_id, { at: at.toISOString() });
        return this.postOut(location, await this.posts.get(location.id, args.post_id));
      } catch (error) {
        const data = toMcpToolError(error, { accountIds });
        if (data && LOCKED_CODES.has(data.codigo))
          throw McpToolFailure.of('MCP_POST_NOT_EDITABLE', 'post_id');
        throw asFailure(error, { accountIds });
      }
    });
  }

  /**
   * MCP-03.7: rascunho ou agendado. O `remove` da tela recusa o agendado (`POST_NOT_DELETABLE`);
   * aqui o post é cancelado e apagado numa transação só (`cancelAndRemove`), e o que já saiu ou
   * está saindo continua recusado, como o post com o cliente ou aprovado por ele.
   */
  apagarPost(call: McpCall, args: McpApagarPostArgsInput) {
    return this.tenant.enter(call, args.subconta_id, 'POSTS_EDIT', async (location, role) => {
      try {
        const current = await this.posts.get(location.id, args.post_id);
        // HIS-02.7: o conector não remove post importado da rede ("Remover do CRM" é só da tela).
        assertNotNative({ native: current.native === true });
        if (!OPEN_POST_STATUSES.has(current.status))
          throw McpToolFailure.of('MCP_POST_NOT_DELETABLE', 'post_id');
        if (mcpPostInClientApproval(location.approvalMode, current.approvalStatus))
          throw McpToolFailure.of('MCP_POST_IN_CLIENT_APPROVAL', 'post_id');
        if (current.status !== 'DRAFT' && !mcpCan(role, MCP_SCHEDULE_PERMISSION)) {
          throw McpToolFailure.of('FORBIDDEN');
        }
        await this.posts.cancelAndRemove(location.id, args.post_id);
        return { post_id: args.post_id, apagado: true as const };
      } catch (error) {
        const data = toMcpToolError(error);
        if (data && LOCKED_CODES.has(data.codigo))
          throw McpToolFailure.of('MCP_POST_NOT_DELETABLE', 'post_id');
        throw asFailure(error, {});
      }
    });
  }

  /** Categoria e tags pelo caminho da marcação da tela (CAT-03.2): fora da versão e da aprovação. */
  private setLabels(
    locationId: string,
    postId: string,
    categoryId: string | null | undefined,
    tagNames: string[] | undefined,
  ): Promise<void> {
    return this.prisma.tenantTransaction(async (tx) => {
      let tagIds: string[] | undefined;
      if (tagNames !== undefined) {
        const { tags, created } = await resolveTagNames(tx, locationId, tagNames);
        for (const tag of created) {
          await this.audit.record({ action: 'tag.created', entity: 'tag', entityId: tag.id }, tx);
        }
        tagIds = tags.map((tag) => tag.id);
      }
      await changePostLabels(tx, this.audit, locationId, postId, {
        ...(categoryId !== undefined && { categoryId }),
        ...(tagIds !== undefined && { tagIds }),
      });
    });
  }

  private postOut(location: McpLocation, post: PostDetail): McpPostOutData {
    const at = post.scheduledAt ?? post.plannedAt;
    const local = at ? localParts(at, location.timezone) : { data: null, hora: null };
    return {
      post_id: post.id,
      versao: post.version,
      status: post.status,
      aprovacao: post.approvalStatus,
      ...local,
      link: mcpPostUrl(this.env.APP_URL, location.id, post.id),
    };
  }
}

/** Erro conhecido → `McpToolFailure`; o inesperado segue como está (vira `INTERNAL_ERROR`). */
function asFailure(error: unknown, ctx: { accountIds?: readonly string[] }): unknown {
  if (error instanceof McpToolFailure) return error;
  const data: McpToolErrorData | null = toMcpToolError(error, ctx);
  return data ? new McpToolFailure(data) : error;
}

const PLATFORM_ORDER: readonly SocialPlatform[] = ['INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE'];
function sortPlatforms(platforms: readonly SocialPlatform[]): SocialPlatform[] {
  return PLATFORM_ORDER.filter((platform) => platforms.includes(platform));
}
