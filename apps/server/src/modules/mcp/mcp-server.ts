import {
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_TOOL_ARGS,
  type McpToolErrorData,
  type McpToolName,
  McpPostInput,
  mcpToolError,
  mcpZodError,
  z,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { toMcpToolError } from './mcp-errors';
import type { McpCall } from './mcp-tenant';
import { McpToolsService } from './mcp-tools.service';

/** Nome e descrição de cada ferramenta, em pt-BR, orientando o Claude (seção 3.4, decisão 7). */
const TOOLS: Readonly<Record<McpToolName, { title: string; description: string }>> = {
  listar_subcontas: {
    title: 'Listar sub-contas',
    description:
      'Lista as sub-contas (clientes) ativas da agência, com id, nome, fuso, modo de aprovação e redes conectadas. Use o id da sub-conta que está nas instruções do projeto; esta lista serve só para conferir.',
  },
  listar_contas: {
    title: 'Listar contas conectadas',
    description:
      'Lista as contas de redes sociais conectadas da sub-conta (id, rede, tipo, nome, @ e status). Só as com pode_receber_posts = true aceitam posts; as outras precisam ser reconectadas no CRM pela equipe.',
  },
  listar_midia: {
    title: 'Listar mídia',
    description:
      'Lista as imagens e vídeos prontos da biblioteca da sub-conta, do mais novo ao mais antigo, com busca por nome, filtro por tipo e paginação (50 por página).',
  },
  listar_categorias_e_tags: {
    title: 'Listar categorias e tags',
    description:
      'Lista as categorias ativas (id, nome, cor) e as tags da sub-conta. Nos posts, a categoria vai por id e as tags por nome (as que não existem são criadas).',
  },
  ver_calendario: {
    title: 'Ver calendário',
    description:
      'Mostra os posts da sub-conta entre duas datas (no máximo 62 dias), com dia e hora no fuso da sub-conta, redes, status, aprovação, início da legenda, categoria, tags e a versão (usada em editar_post).',
  },
  melhores_horarios: {
    title: 'Melhores horários',
    description:
      'Sugere até 3 horários para postar nas contas escolhidas, com o mesmo cálculo do modal de agendar do CRM (histórico de alcance ou padrão da rede).',
  },
  enviar_midia: {
    title: 'Enviar mídia',
    description:
      'Grava na biblioteca da sub-conta uma imagem (JPEG, PNG, WebP) ou vídeo (MP4, MOV) criado ou anexado aqui: em conteudo_base64 (até 8 MB) ou por url https pública (até 100 MB). Devolve o midia_id para usar em criar_post. Vídeos maiores sobem pela tela de Mídia do CRM.',
  },
  regras_das_redes: {
    title: 'Regras das redes',
    description:
      'Devolve os limites que o CRM confere em cada rede conectada da sub-conta: tamanho da legenda, hashtags, menções, mídias por post, formatos, tipos, proporções, primeiro comentário e colaboradores do Instagram (posts em colaboração). Consulte antes de montar os posts.',
  },
  criar_post: {
    title: 'Criar post',
    description:
      'Cria um post na sub-conta, como rascunho (padrão, com dia e hora planejados opcionais) ou agendado (modo "agendar", a pelo menos 15 minutos daqui, no fuso da sub-conta). Com aprovação ligada na sub-conta, o post agendado fica pendente até a equipe aprovar no CRM. O conector nunca aprova nem publica na hora.',
  },
  criar_posts_em_lote: {
    title: 'Criar posts em lote',
    description:
      'Cria de 1 a 31 posts na mesma sub-conta, cada um com as mesmas regras de criar_post. Os válidos são criados; os recusados voltam com o índice, o campo e o motivo, para corrigir e enviar só eles de novo.',
  },
  editar_post: {
    title: 'Editar post',
    description:
      'Altera um rascunho ou post agendado que ainda não saiu: legenda, ajustes por conta, primeiro comentário, mídia, categoria, tags, contas ou dia e hora. Exige a versão atual do post (de ver_calendario ou da criação); se outra pessoa mudou o post, leia de novo.',
  },
  apagar_post: {
    title: 'Apagar post',
    description:
      'Apaga um rascunho ou post agendado que ainda não saiu (o agendado é cancelado e apagado). Post publicado ou em envio não pode ser apagado pelo conector.',
  },
};

type JsonSchema = Record<string, unknown>;

/** JSON Schema da entrada, do zod do shared (o que o cliente pode mandar, com os padrões opcionais). */
function inputSchemaOf(name: McpToolName): Tool['inputSchema'] {
  const schema = z.toJSONSchema(MCP_TOOL_ARGS[name], { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  delete schema.$schema;
  if (name === 'criar_posts_em_lote') {
    // O lote é validado item a item pela ferramenta; o cliente vê a forma de cada post.
    const item = z.toJSONSchema(McpPostInput, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
    delete item.$schema;
    const properties = schema.properties as Record<string, JsonSchema>;
    properties.posts = { ...properties.posts, items: item };
  }
  return { ...schema, type: 'object' } as Tool['inputSchema'];
}

const TOOL_LIST: Tool[] = (Object.keys(TOOLS) as McpToolName[]).map((name) => ({
  name,
  title: TOOLS[name].title,
  description: TOOLS[name].description,
  inputSchema: inputSchemaOf(name),
  annotations: {
    title: TOOLS[name].title,
    readOnlyHint: MCP_READ_ONLY_TOOLS.includes(name),
    destructiveHint: MCP_DESTRUCTIVE_TOOLS.includes(name),
    idempotentHint: MCP_READ_ONLY_TOOLS.includes(name),
    openWorldHint: name === 'enviar_midia',
  },
}));

const isToolName = (name: string): name is McpToolName => Object.hasOwn(TOOLS, name);

const json = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
});

const toolError = (data: McpToolErrorData): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify(data) }],
});

/**
 * Servidor MCP sem estado (ADR-030): um `Server` do SDK por pedido HTTP, com a identidade de quem
 * chama presa no fechamento. `tools/call` valida os argumentos com o zod do shared (erro no formato
 * de MCP-03.5), roda a ferramenta e registra só nome, sub-conta, autorização, duração e resultado
 * (MCP-05.5).
 */
@Injectable()
export class McpServerFactory {
  private readonly logger = new Logger('McpTools');

  constructor(private readonly tools: McpToolsService) {}

  create(call: McpCall): Server {
    const server = new Server(
      { name: 'crmsociais', title: 'CRM Sociais', version: '1.0.0' },
      {
        capabilities: { tools: {} },
        instructions:
          'CRM Sociais da agência: crie rascunhos e agende posts nas sub-contas dos clientes. Use sempre o subconta_id das instruções do projeto. O conector não aprova nem publica na hora. Tudo em português do Brasil.',
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOL_LIST }));
    server.setRequestHandler(CallToolRequestSchema, (request) =>
      this.call(call, request.params.name, request.params.arguments ?? {}),
    );
    return server;
  }

  private async call(call: McpCall, name: string, rawArgs: unknown): Promise<CallToolResult> {
    const started = Date.now();
    const locationId = subcontaOf(rawArgs);
    const finish = (result: 'ok' | 'error', codigo?: string) =>
      this.logger.log({
        msg: 'mcp_tool',
        tool: isToolName(name) ? name : 'desconhecida',
        locationId,
        authorizationId: call.identity.authorizationId,
        durationMs: Date.now() - started,
        result,
        ...(codigo && { code: codigo }),
      });
    if (!isToolName(name)) {
      finish('error', 'VALIDATION_ERROR');
      return toolError({ ...mcpToolError('VALIDATION_ERROR'), mensagem: 'Ferramenta desconhecida.' });
    }
    const parsed = MCP_TOOL_ARGS[name].safeParse(rawArgs);
    if (!parsed.success) {
      const data = mcpZodError(parsed.error);
      finish('error', data.codigo);
      return toolError(data);
    }
    try {
      const value = await this.run(call, name, parsed.data);
      finish('ok');
      return json(value);
    } catch (error) {
      // Falha da ferramenta ou erro de domínio dos services (código estável, sem dados do pedido).
      const known = toMcpToolError(error);
      if (known) {
        finish('error', known.codigo);
        return toolError(known);
      }
      // Só o nome do erro: a mensagem pode trazer dados do pedido.
      this.logger.error({
        msg: 'mcp_tool_failed',
        tool: name,
        locationId,
        authorizationId: call.identity.authorizationId,
        err: error instanceof Error ? error.name : 'unknown',
      });
      finish('error', 'INTERNAL_ERROR');
      return toolError(mcpToolError('INTERNAL_ERROR'));
    }
  }

  private run(call: McpCall, name: McpToolName, args: unknown): Promise<unknown> {
    const tools = this.tools;
    switch (name) {
      case 'listar_subcontas':
        return tools.listarSubcontas(call);
      case 'listar_contas':
        return tools.listarContas(call, (args as { subconta_id: string }).subconta_id);
      case 'listar_midia':
        return tools.listarMidia(call, args as Parameters<McpToolsService['listarMidia']>[1]);
      case 'listar_categorias_e_tags':
        return tools.listarCategoriasETags(call, (args as { subconta_id: string }).subconta_id);
      case 'ver_calendario':
        return tools.verCalendario(call, args as Parameters<McpToolsService['verCalendario']>[1]);
      case 'melhores_horarios':
        return tools.melhoresHorarios(call, args as Parameters<McpToolsService['melhoresHorarios']>[1]);
      case 'enviar_midia':
        return tools.enviarMidia(call, args as Parameters<McpToolsService['enviarMidia']>[1]);
      case 'regras_das_redes':
        return tools.regrasDasRedes(call, (args as { subconta_id: string }).subconta_id);
      case 'criar_post':
        return tools.criarPost(call, args as Parameters<McpToolsService['criarPost']>[1]);
      case 'criar_posts_em_lote': {
        const lote = args as { subconta_id: string; posts: unknown[] };
        return tools.criarPostsEmLote(call, lote.subconta_id, lote.posts);
      }
      case 'editar_post':
        return tools.editarPost(call, args as Parameters<McpToolsService['editarPost']>[1]);
      case 'apagar_post':
        return tools.apagarPost(call, args as Parameters<McpToolsService['apagarPost']>[1]);
    }
  }
}

/** Só um uuid vai para o log (nunca os outros argumentos). */
function subcontaOf(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const value = (args as { subconta_id?: unknown }).subconta_id;
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value.toLowerCase() : undefined;
}
