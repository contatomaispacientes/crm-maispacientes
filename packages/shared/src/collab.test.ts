import { describe, expect, it } from 'vitest';
import {
  COLLAB_FORMATS,
  COLLAB_INVITE_STATUS_LABELS,
  COLLAB_INVITE_STATUSES,
  COLLAB_FILTERS,
  COLLAB_MESSAGES,
  collaboratorIssues,
  collaboratorsOf,
  isValidInstagramHandle,
  normalizeInstagramHandle,
  supportsCollaborators,
} from './collab.js';
import { MCP_COLLAB_RULE, buildMcpInstructions, mcpNetworkRules } from './mcp.js';
import { POST_FAILURE_MESSAGES } from './posts.js';
import { validateTarget, type MediaForValidation } from './post-rules.js';
import { MetricsPostsQuery } from './schemas/metrics.js';
import { McpEditarPostArgs, McpPostInput, mcpEditToUpdate, mcpPostToCreateBody } from './schemas/mcp.js';
import {
  CalendarQuery,
  InstagramHandle,
  InstagramOptions,
  ListPostsQuery,
  POST_OPTIONS_SCHEMAS,
  TargetInput,
} from './schemas/posts.js';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const POST_ID = '22222222-2222-4222-8222-222222222222';
const PHOTO: MediaForValidation = {
  kind: 'IMAGE',
  mime: 'image/jpeg',
  sizeBytes: 1_000_000,
  width: 1080,
  height: 1080,
  durationMs: null,
};

const igTarget = (collaborators: string[], format: 'PHOTO' | 'CAROUSEL' | 'REEL' = 'PHOTO') => ({
  platform: 'INSTAGRAM' as const,
  format,
  caption: 'Legenda',
  media: format === 'CAROUSEL' ? [PHOTO, PHOTO] : [PHOTO],
  options: { collaborators },
});

describe('[COL-01.2] InstagramHandle', () => {
  it('[COL-01.2] aceita nomes válidos e normaliza: tira o @ e põe em minúsculas', () => {
    expect(InstagramHandle.parse('@Dra.Ana_01')).toBe('dra.ana_01');
    expect(InstagramHandle.parse('  clinica.sorriso ')).toBe('clinica.sorriso');
    expect(InstagramHandle.parse('a')).toBe('a');
    expect(InstagramHandle.parse('x'.repeat(30))).toBe('x'.repeat(30));
    expect(normalizeInstagramHandle('@ABC')).toBe('abc');
  });

  it.each([
    ['vazio', ''],
    ['só o @', '@'],
    ['31 caracteres', 'x'.repeat(31)],
    ['ponto no início', '.ana'],
    ['ponto no fim', 'ana.'],
    ['ponto duplo', 'ana..maria'],
    ['hífen', 'ana-maria'],
    ['espaço no meio', 'ana maria'],
    ['acento', 'joão'],
    ['dois @', '@@ana'],
    ['url', 'https://instagram.com/ana'],
  ])('[COL-01.2] recusa %s, com a mensagem em pt-BR', (_name, value) => {
    const result = InstagramHandle.safeParse(value);
    expect(result.success).toBe(false);
    expect(isValidInstagramHandle(value)).toBe(false);
    if (!result.success && value.length <= 64) {
      expect(result.error.issues[0]?.message).toBe(COLLAB_MESSAGES.HANDLE_INVALID);
    }
  });
});

describe('[COL-01.6] InstagramOptions', () => {
  it('[COL-01.6] colaboradores ficam nas opções do destino, com padrão []', () => {
    expect(InstagramOptions.parse({})).toEqual({ collaborators: [] });
    expect(POST_OPTIONS_SCHEMAS.INSTAGRAM.parse({ collaborators: ['@Ana', 'bia'] })).toEqual({
      collaborators: ['ana', 'bia'],
    });
    const target = TargetInput.parse({
      accountId: ACCOUNT_ID,
      format: 'PHOTO',
      options: { collaborators: ['@Ana'] },
    });
    expect(target.options).toEqual({ collaborators: ['ana'] });
  });

  it('[COL-01.2] recusa o 4º colaborador', () => {
    const result = InstagramOptions.safeParse({ collaborators: ['a', 'b', 'c', 'd'] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(COLLAB_MESSAGES.TOO_MANY);
  });

  it('[COL-01.2] recusa repetição, inclusive depois da normalização', () => {
    const result = InstagramOptions.safeParse({ collaborators: ['ana', '@ANA'] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(COLLAB_MESSAGES.REPEATED);
  });

  it('[COL-06.1] é estrito: campo desconhecido é recusado', () => {
    expect(InstagramOptions.safeParse({ collaborators: [], userTags: ['x'] }).success).toBe(false);
  });
});

describe('[COL-01.3] formatos com colaboração', () => {
  it('[COL-01.3] Instagram aceita foto, carrossel e reel; o resto não', () => {
    expect(COLLAB_FORMATS.INSTAGRAM).toEqual(['PHOTO', 'CAROUSEL', 'REEL']);
    expect(supportsCollaborators('INSTAGRAM', 'REEL')).toBe(true);
    expect(supportsCollaborators('INSTAGRAM', 'TEXT')).toBe(false);
    expect(supportsCollaborators('FACEBOOK', 'PHOTO')).toBe(false);
    expect(supportsCollaborators('TIKTOK', 'VIDEO')).toBe(false);
  });
});

describe('[COL-01.2] collaboratorIssues e validateTarget', () => {
  it('[COL-01.2] foto, carrossel e reel com até 3 colaboradores passam', () => {
    for (const format of ['PHOTO', 'CAROUSEL'] as const) {
      expect(validateTarget(igTarget(['ana', 'bia', 'carla'], format))).toEqual([]);
    }
    expect(collaboratorIssues({ platform: 'INSTAGRAM', format: 'REEL', collaborators: ['ana'] })).toEqual([]);
    expect(collaboratorIssues({ platform: 'INSTAGRAM', format: 'TEXT', collaborators: [] })).toEqual([]);
  });

  it('[COL-01.2] recusa o 4º colaborador', () => {
    const issues = validateTarget(igTarget(['a', 'b', 'c', 'd']));
    expect(issues).toContainEqual({
      code: 'FIELD_INVALID',
      field: 'options.collaborators',
      message: COLLAB_MESSAGES.TOO_MANY,
    });
    expect(
      collaboratorIssues({ platform: 'INSTAGRAM', format: 'PHOTO', collaborators: ['a', 'b', 'c', 'd'] }),
    ).toContainEqual(expect.objectContaining({ message: COLLAB_MESSAGES.TOO_MANY }));
  });

  it('[COL-01.2] recusa repetição e aponta o item', () => {
    expect(
      collaboratorIssues({ platform: 'INSTAGRAM', format: 'PHOTO', collaborators: ['ana', '@Ana'] }),
    ).toEqual([
      { code: 'FIELD_INVALID', field: 'options.collaborators.1', message: COLLAB_MESSAGES.REPEATED },
    ]);
    expect(validateTarget(igTarget(['ana', 'ana']))).toContainEqual(
      expect.objectContaining({ field: 'options.collaborators', message: COLLAB_MESSAGES.REPEATED }),
    );
  });

  it('[COL-01.2] recusa o próprio @ da conta que publica', () => {
    const issues = validateTarget({ ...igTarget(['bia', 'clinica.x']), account: { username: '@Clinica.X' } });
    expect(issues).toEqual([
      { code: 'FIELD_INVALID', field: 'options.collaborators.1', message: COLLAB_MESSAGES.OWN_ACCOUNT },
    ]);
    // Sem o @ da conta conhecido, a regra não se aplica.
    expect(validateTarget(igTarget(['clinica.x']))).toEqual([]);
  });

  it('[COL-01.2] nome inválido recebe a mensagem em pt-BR', () => {
    expect(validateTarget(igTarget(['ana..bia']))).toContainEqual({
      code: 'FIELD_INVALID',
      field: 'options.collaborators.0',
      message: COLLAB_MESSAGES.HANDLE_INVALID,
    });
  });

  it('[COL-01.3] recusa colaboradores em formato sem suporte', () => {
    expect(collaboratorIssues({ platform: 'INSTAGRAM', format: 'TEXT', collaborators: ['ana'] })).toEqual([
      {
        code: 'FIELD_INVALID',
        field: 'options.collaborators',
        message: COLLAB_MESSAGES.FORMAT_NOT_SUPPORTED,
      },
    ]);
  });

  it('[COL-01.3] colaboradores fora do Instagram recebem a mensagem da spec, e o resto segue validado', () => {
    const issues = validateTarget({
      platform: 'FACEBOOK',
      format: 'PHOTO',
      caption: 'x',
      media: [PHOTO],
      options: { collaborators: ['ana'] },
    });
    expect(issues).toEqual([
      { code: 'FIELD_INVALID', field: 'options.collaborators', message: COLLAB_MESSAGES.ONLY_INSTAGRAM },
    ]);
  });
});

describe('[COL-03.1] CollabInviteStatus', () => {
  it('[COL-03.1] quatro status com rótulos pt-BR', () => {
    expect(COLLAB_INVITE_STATUSES).toEqual(['PENDING', 'ACCEPTED', 'DECLINED', 'UNKNOWN']);
    expect(COLLAB_INVITE_STATUS_LABELS).toEqual({
      PENDING: 'Pendente',
      ACCEPTED: 'Aceito',
      DECLINED: 'Recusado',
      UNKNOWN: 'Desconhecido',
    });
  });

  it('mensagens da spec 16 no texto aprovado', () => {
    expect(COLLAB_MESSAGES.INVITE_NOTE).toBe(
      'Cada conta convidada recebe um convite no Instagram. O post só aparece no perfil dela depois que ela aceitar. Peça para conferir em Atividade → Convites de colaboração.',
    );
    expect(COLLAB_MESSAGES.REJECTED).toBe(
      'O Instagram recusou um colaborador. Confira os @ e se as contas são públicas e aceitam convites de colaboração.',
    );
    expect(COLLAB_MESSAGES.INVITE_HINT).toBe(
      'Se o convite não chegou, peça para a conta abrir o perfil dela → Atividade → Convites de colaboração.',
    );
    expect(COLLAB_MESSAGES.FACEBOOK_NOTE).toBe(
      'O Facebook não permite convidar colaboradores por integração neste tipo de post.',
    );
  });
});

describe('[COL-01.5] MCP', () => {
  const NOW = new Date('2026-12-23T12:00:00Z');
  const base = { contas: [{ conta_id: ACCOUNT_ID, formato: 'PHOTO', colaboradores: ['@Dra.Ana', 'bia'] }] };

  it('[COL-01.5] criar_post mapeia colaboradores para options.collaborators, normalizados', () => {
    const input = McpPostInput.parse(base);
    const result = mcpPostToCreateBody(input, { timeZone: 'America/Sao_Paulo', now: NOW });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.body.targets[0]?.options).toEqual({ collaborators: ['dra.ana', 'bia'] });
  });

  it('[COL-01.5] editar_post mapeia colaboradores', () => {
    const input = McpEditarPostArgs.parse({ subconta_id: ACCOUNT_ID, post_id: POST_ID, versao: 2, ...base });
    const { update } = mcpEditToUpdate(input, { timeZone: 'America/Sao_Paulo' });
    expect(update.targets?.[0]?.options).toEqual({ collaborators: ['dra.ana', 'bia'] });
  });

  it('[COL-01.5] mesmas regras: 4º, repetição e nome inválido são recusados', () => {
    const conta = (colaboradores: string[]) => ({
      contas: [{ conta_id: ACCOUNT_ID, formato: 'PHOTO', colaboradores }],
    });
    expect(McpPostInput.safeParse(conta(['a', 'b', 'c', 'd'])).success).toBe(false);
    expect(McpPostInput.safeParse(conta(['a', '@A'])).success).toBe(false);
    expect(McpPostInput.safeParse(conta(['a..b'])).success).toBe(false);
  });

  it('[COL-01.5] colaboradores não vão junto com opções de outra rede', () => {
    const result = McpPostInput.safeParse({
      contas: [{ conta_id: ACCOUNT_ID, formato: 'PHOTO', colaboradores: ['ana'], facebook: {} }],
    });
    expect(result.success).toBe(false);
  });

  it('[COL-01.5] regras_das_redes descreve a regra no Instagram e só nele', () => {
    const [facebook, instagram] = mcpNetworkRules(['INSTAGRAM', 'FACEBOOK']);
    expect(facebook?.rede).toBe('FACEBOOK');
    expect(facebook?.colaboradores).toBeUndefined();
    expect(instagram?.colaboradores).toEqual({
      maximo: 3,
      formatos: ['PHOTO', 'CAROUSEL', 'REEL'],
      regra: MCP_COLLAB_RULE,
    });
    const text = buildMcpInstructions({
      connectorUrl: 'https://app.exemplo/mcp',
      location: { id: ACCOUNT_ID, name: 'Clínica', timezone: 'America/Sao_Paulo', approvalMode: 'NONE' },
      platforms: ['INSTAGRAM'],
    });
    expect(text).toContain(`colaboradores: ${MCP_COLLAB_RULE}`);
  });
});

describe('[COL-01.2] mensagens dos colaboradores na entrada da api', () => {
  it('[COL-01.2] a união das opções recusada pelos colaboradores traz a mensagem deles', () => {
    const parse = (collaborators: string[]) =>
      TargetInput.safeParse({ accountId: ACCOUNT_ID, format: 'PHOTO', options: { collaborators } });
    expect(parse(['ana..bia']).error?.issues[0]?.message).toBe(COLLAB_MESSAGES.HANDLE_INVALID);
    expect(parse(['a', 'b', 'c', 'd']).error?.issues[0]?.message).toBe(COLLAB_MESSAGES.TOO_MANY);
    // Opção de outra rede segue a mensagem padrão.
    const other = TargetInput.safeParse({ accountId: ACCOUNT_ID, format: 'PHOTO', options: { foo: 1 } });
    expect(other.error?.issues[0]?.message).not.toBe(COLLAB_MESSAGES.HANDLE_INVALID);
  });
});

describe('[COL-01.6] collaboratorsOf', () => {
  it('[COL-01.6] lê options.collaborators; options antigas ou fora do formato viram []', () => {
    expect(collaboratorsOf({ collaborators: ['ana', 'bia'] })).toEqual(['ana', 'bia']);
    expect(collaboratorsOf({})).toEqual([]);
    expect(collaboratorsOf(null)).toEqual([]);
    expect(collaboratorsOf({ collaborators: 'ana' })).toEqual([]);
  });
});

describe('[COL-02.2] mensagem da recusa', () => {
  it('[COL-02.2] POST_FAILURE_MESSAGES.COLLABORATOR_REJECTED é a mensagem da spec', () => {
    expect(POST_FAILURE_MESSAGES.COLLABORATOR_REJECTED).toBe(COLLAB_MESSAGES.REJECTED);
  });
});

describe('[COL-04.2] filtro "Em colaboração"', () => {
  it('[COL-04.2] `collab=yes|no` na lista, no calendário e nas Estatísticas; outro valor é recusado', () => {
    expect(COLLAB_FILTERS).toEqual(['yes', 'no']);
    expect(ListPostsQuery.parse({ collab: 'yes' }).collab).toBe('yes');
    expect(ListPostsQuery.safeParse({ collab: 'sim' }).success).toBe(false);
    const range = { from: '2026-12-01', to: '2026-12-10' };
    expect(CalendarQuery.parse({ ...range, collab: 'no' }).collab).toBe('no');
    expect(MetricsPostsQuery.parse({ ...range, collab: 'yes' }).collab).toBe('yes');
    expect(MetricsPostsQuery.safeParse({ ...range, collab: 'YES' }).success).toBe(false);
  });
});
