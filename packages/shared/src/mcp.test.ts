import { describe, expect, it } from 'vitest';
import {
  buildMcpInstructions,
  isAllowedMcpRedirectUri,
  MCP_BATCH_MAX,
  MCP_ERROR_CODES,
  MCP_ERROR_MESSAGES,
  MCP_PERMISSIONS,
  MCP_SCOPE,
  MCP_TOOL_NAMES,
  MCP_TOOL_PERMISSIONS,
  MCP_TTL,
  mcpAllows,
  mcpNetworkRules,
  mcpPostInClientApproval,
  mcpPostUrl,
  mcpRedirectSummary,
  mcpRedirectUriMatches,
} from './mcp.js';
import { PERMISSIONS } from './permissions.js';
import { RATE_LIMITS } from './rate-limits.js';
import { AUDIT_ACTIONS } from './schemas/audit.js';
import {
  base64DecodedBytes,
  MCP_TOOL_ARGS,
  McpAuthorizeQuery,
  McpCriarPostsEmLoteArgs,
  McpEditarPostArgs,
  McpEnviarMidiaArgs,
  mcpEditToUpdate,
  McpPostInput,
  mcpPostToCreateBody,
  McpTokenBody,
  McpVerCalendarioArgs,
  parseMcpClientRegistration,
  sanitizeMcpClientName,
} from './schemas/mcp.js';
import { CreatePostBody, UpdatePostBody } from './schemas/posts.js';

const UUID = '7f9c2ba4-e88f-4e6b-9a4d-2a3a7f0e1b11';
const UUID2 = '1b6a1f8e-2c3d-4e5f-8a9b-0c1d2e3f4a5b';
const TZ = 'America/Sao_Paulo';
const NOW = new Date('2027-01-05T12:00:00.000Z'); // 09:00 em São Paulo

describe('[MCP-01.2] lista permitida de redirect_uri', () => {
  it('[MCP-01.2] aceita os callbacks do Claude e o retorno local em qualquer porta e caminho', () => {
    for (const uri of [
      'https://claude.ai/api/mcp/auth_callback',
      'https://claude.com/api/mcp/auth_callback',
      'http://localhost:3118/callback',
      'http://127.0.0.1:54321/callback',
      'http://localhost/callback',
      'http://127.0.0.1:8080/outro/caminho?x=1',
      'http://localhost:3118',
    ]) {
      expect(isAllowedMcpRedirectUri(uri), uri).toBe(true);
    }
  });

  it('[MCP-01.2] recusa outros esquemas, hosts parecidos, userinfo, fragmento e formas não canônicas', () => {
    for (const uri of [
      'http://claude.ai/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/auth_callback/',
      'https://claude.ai/api/mcp/auth_callback?x=1',
      'https://claude.ai:443/api/mcp/auth_callback',
      'https://claude.ai:8443/api/mcp/auth_callback',
      'https://CLAUDE.AI/api/mcp/auth_callback',
      'https://claude.ai./api/mcp/auth_callback',
      'https://claude.ai.evil.com/api/mcp/auth_callback',
      'https://evilclaude.ai/api/mcp/auth_callback',
      'https://evil.com/api/mcp/auth_callback#https://claude.ai/api/mcp/auth_callback',
      'https://user@claude.ai/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/../mcp/auth_callback',
      'https://claude.ai\\@evil.com/api/mcp/auth_callback',
      'https://localhost/callback',
      'http://localhost.evil.com/callback',
      'http://user:pw@localhost:3000/callback',
      'http://localhost:3000/callback#frag',
      'http://[::1]:3000/callback',
      'http://0x7f.0.0.1:3000/callback',
      'http://127.1:3000/callback',
      'http://127.0.0.2:3000/callback',
      'javascript:alert(1)',
      'custom-app://callback',
      'file:///etc/passwd',
      '',
      'não é url',
      ` https://claude.ai/api/mcp/auth_callback`,
      `http://localhost:3000/${'a'.repeat(2_100)}`,
    ]) {
      expect(isAllowedMcpRedirectUri(uri), uri).toBe(false);
    }
  });

  it('[MCP-01.4] o retorno local casa sem a porta; o do Claude só exato', () => {
    expect(mcpRedirectUriMatches('http://localhost:5555/callback', 'http://localhost:3118/callback')).toBe(
      true,
    );
    expect(mcpRedirectUriMatches('http://127.0.0.1:5555/callback', 'http://127.0.0.1/callback')).toBe(true);
    expect(mcpRedirectUriMatches('http://localhost:5555/outro', 'http://localhost:3118/callback')).toBe(
      false,
    );
    expect(mcpRedirectUriMatches('http://127.0.0.1:5555/callback', 'http://localhost:3118/callback')).toBe(
      false,
    );
    expect(
      mcpRedirectUriMatches(
        'https://claude.ai/api/mcp/auth_callback',
        'https://claude.ai/api/mcp/auth_callback',
      ),
    ).toBe(true);
    expect(
      mcpRedirectUriMatches(
        'https://claude.com/api/mcp/auth_callback',
        'https://claude.ai/api/mcp/auth_callback',
      ),
    ).toBe(false);
    expect(mcpRedirectUriMatches('https://evil.com/x', 'https://evil.com/x')).toBe(false);
  });

  it('[MCP-01.3] resumo do retorno para a tela de consentimento', () => {
    expect(mcpRedirectSummary(['http://localhost:3118/callback', 'http://127.0.0.1:3118/callback'])).toEqual({
      hosts: ['localhost:3118', '127.0.0.1:3118'],
      loopbackOnly: true,
    });
    expect(mcpRedirectSummary(['https://claude.ai/api/mcp/auth_callback']).loopbackOnly).toBe(false);
  });
});

describe('[MCP-01.2] registro dinâmico', () => {
  it('[MCP-01.2] aceita o registro do Claude, ignora campos desconhecidos e saneia o nome', () => {
    const result = parseMcpClientRegistration({
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      client_name: '  Claude\u0000 \n web  ',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      client_uri: 'https://claude.ai',
      logo_uri: 'https://claude.ai/logo.png',
    });
    expect(result).toEqual({
      ok: true,
      data: {
        redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
        clientName: 'Claude web',
        tokenEndpointAuthMethod: 'none',
        grantTypes: ['authorization_code', 'refresh_token'],
      },
    });
  });

  it('[MCP-01.2] recusa endereço fora da lista com invalid_redirect_uri', () => {
    for (const redirect_uris of [
      ['https://claude.ai/api/mcp/auth_callback', 'https://evil.com/cb'],
      [],
      'https://claude.ai/api/mcp/auth_callback',
      Array.from({ length: 6 }, (_, i) => `http://localhost:${3000 + i}/callback`),
      ['http://localhost:3000/cb', 'http://localhost:3000/cb'],
    ]) {
      const result = parseMcpClientRegistration({ redirect_uris });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe('invalid_redirect_uri');
    }
    expect(parseMcpClientRegistration({})).toMatchObject({ ok: false, error: 'invalid_redirect_uri' });
  });

  it('[MCP-01.2] recusa metadados inválidos com invalid_client_metadata', () => {
    const base = { redirect_uris: ['http://localhost:3000/callback'] };
    for (const extra of [
      { token_endpoint_auth_method: 'private_key_jwt' },
      { grant_types: ['client_credentials'] },
      { response_types: ['token'] },
      { scope: 'crm admin' },
    ]) {
      expect(parseMcpClientRegistration({ ...base, ...extra })).toMatchObject({
        ok: false,
        error: 'invalid_client_metadata',
      });
    }
  });

  it('[MCP-01.2] nome vazio ou ausente vira o padrão; longo é cortado em 100', () => {
    expect(sanitizeMcpClientName(undefined)).toBe('Cliente MCP');
    expect(sanitizeMcpClientName('   ')).toBe('Cliente MCP');
    expect(sanitizeMcpClientName('a'.repeat(300))).toHaveLength(100);
  });
});

describe('[MCP-01.4] authorize e token', () => {
  const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  const authorize = {
    response_type: 'code',
    client_id: 'abc',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    scope: 'crm',
    resource: 'https://app.exemplo.com.br/api/mcp',
  };

  it('[MCP-01.4] exige code, PKCE S256 e escopo crm', () => {
    expect(McpAuthorizeQuery.safeParse(authorize).success).toBe(true);
    expect(McpAuthorizeQuery.safeParse({ ...authorize, extra: '1' }).success).toBe(true);
    expect(McpAuthorizeQuery.safeParse({ ...authorize, code_challenge_method: 'plain' }).success).toBe(false);
    expect(McpAuthorizeQuery.safeParse({ ...authorize, code_challenge: undefined }).success).toBe(false);
    expect(McpAuthorizeQuery.safeParse({ ...authorize, code_challenge: 'curto' }).success).toBe(false);
    expect(McpAuthorizeQuery.safeParse({ ...authorize, response_type: 'token' }).success).toBe(false);
    expect(McpAuthorizeQuery.safeParse({ ...authorize, scope: 'crm offline_access' }).success).toBe(false);
  });

  it('[MCP-01.5] token: código com verificador PKCE ou renovação', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(
      McpTokenBody.safeParse({
        grant_type: 'authorization_code',
        code: 'c',
        redirect_uri: authorize.redirect_uri,
        code_verifier: verifier,
        client_id: 'abc',
      }).success,
    ).toBe(true);
    expect(
      McpTokenBody.safeParse({
        grant_type: 'authorization_code',
        code: 'c',
        redirect_uri: authorize.redirect_uri,
        code_verifier: 'curto',
        client_id: 'abc',
      }).success,
    ).toBe(false);
    expect(
      McpTokenBody.safeParse({ grant_type: 'refresh_token', refresh_token: 'r', client_id: 'abc' }).success,
    ).toBe(true);
    expect(McpTokenBody.safeParse({ grant_type: 'client_credentials', client_id: 'abc' }).success).toBe(
      false,
    );
  });

  it('[MCP-01.5] validades: código 10 min, acesso 1 h, renovação 30 dias; escopo crm', () => {
    expect(MCP_TTL.authCodeMs).toBe(600_000);
    expect(MCP_TTL.accessTokenMs).toBe(3_600_000);
    expect(MCP_TTL.refreshTokenMs).toBe(30 * 86_400_000);
    expect(MCP_SCOPE).toBe('crm');
  });

  it('[MCP-01.7] ações de auditoria da conexão', () => {
    expect(AUDIT_ACTIONS).toEqual(
      expect.arrayContaining(['mcp.authorized', 'mcp.revoked', 'mcp.token_reuse_detected']),
    );
  });
});

describe('[MCP-05.2] ferramentas e permissões', () => {
  it('[MCP-05.2] doze ferramentas, cada uma com argumentos e permissão dentro do teto do conector', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(12);
    expect(Object.keys(MCP_TOOL_ARGS).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    for (const tool of MCP_TOOL_NAMES) {
      const permission = MCP_TOOL_PERMISSIONS[tool];
      if (permission) expect(mcpAllows(permission)).toBe(true);
    }
  });

  it('[MCP-05.2] o teto não inclui aprovar, conexões, usuários, relatórios nem apagar mídia', () => {
    expect([...MCP_PERMISSIONS].sort()).toEqual(
      [
        'LOCATION_VIEW',
        'SOCIAL_ACCOUNTS_VIEW',
        'MEDIA_VIEW',
        'MEDIA_UPLOAD',
        'POSTS_VIEW',
        'POSTS_EDIT',
        'POSTS_PUBLISH',
        'METRICS_VIEW',
      ].sort(),
    );
    for (const permission of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]) {
      if (!(MCP_PERMISSIONS as readonly string[]).includes(permission))
        expect(mcpAllows(permission)).toBe(false);
    }
  });

  it('[MCP-05.3] limites nomeados do conector', () => {
    expect(RATE_LIMITS.mcp_tools).toEqual({ limit: 60, ttlMs: 60_000, key: 'authorization' });
    expect(RATE_LIMITS.mcp_media).toEqual({ limit: 30, ttlMs: 3_600_000, key: 'authorization' });
    expect(RATE_LIMITS.mcp_token).toEqual({ limit: 30, ttlMs: 60_000, key: 'ip' });
    expect(RATE_LIMITS.mcp_register).toEqual({ limit: 10, ttlMs: 3_600_000, key: 'ip' });
    expect(RATE_LIMITS.mcp_authorize).toEqual({ limit: 30, ttlMs: 60_000, key: 'ip' });
  });

  it('[MCP-03.5] todo código próprio tem mensagem em pt-BR', () => {
    for (const code of MCP_ERROR_CODES) expect(MCP_ERROR_MESSAGES[code].length).toBeGreaterThan(10);
    expect(MCP_ERROR_MESSAGES.LOCATION_NOT_FOUND).toContain('Sub-conta não encontrada');
  });
});

describe('[MCP-03.6] [MCP-03.7] post com o cliente', () => {
  it('[MCP-03.6] recusa só aguardando cliente ou aprovado em modo que envolve o cliente', () => {
    const modes = ['NONE', 'INTERNAL', 'CLIENT', 'INTERNAL_AND_CLIENT'] as const;
    const statuses = ['NONE', 'PENDING_INTERNAL', 'PENDING_CLIENT', 'CHANGES_REQUESTED', 'APPROVED'] as const;
    const refused: string[] = [];
    for (const mode of modes)
      for (const status of statuses)
        if (mcpPostInClientApproval(mode, status)) refused.push(`${mode}|${status}`);
    expect(refused).toEqual([
      'CLIENT|PENDING_CLIENT',
      'CLIENT|APPROVED',
      'INTERNAL_AND_CLIENT|PENDING_CLIENT',
      'INTERNAL_AND_CLIENT|APPROVED',
    ]);
    expect(MCP_ERROR_MESSAGES.MCP_POST_IN_CLIENT_APPROVAL).toBe(
      'Este post já está com o cliente para aprovação ou foi aprovado por ele. Edite pelo CRM.',
    );
  });
});

describe('[MCP-03.1] McpPostInput → CreatePostBody', () => {
  const post = {
    contas: [
      { conta_id: UUID, formato: 'PHOTO', legenda: 'Só no Instagram', primeiro_comentario: '#saude' },
      { conta_id: UUID2, formato: 'VIDEO', youtube: { titulo: 'Dica', privacidade: 'NAO_LISTADO' } },
    ],
    legenda: 'Legenda-base',
    primeiro_comentario: 'Comentário-base',
    midia_ids: [UUID2, UUID],
    categoria_id: UUID,
    tags: ['#Saúde', 'dicas'],
    data: '2027-01-06',
    hora: '18:30',
  };

  it('[MCP-03.1] rascunho: dia e hora no fuso da sub-conta em plannedAt, ajustes, mídia na ordem e categoria', () => {
    const input = McpPostInput.parse(post);
    expect(input.modo).toBe('rascunho');
    const result = mcpPostToCreateBody(input, { timeZone: TZ, now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body).toEqual({
      caption: 'Legenda-base',
      firstComment: 'Comentário-base',
      plannedAt: '2027-01-06T21:30:00.000Z',
      mediaAssetIds: [UUID2, UUID],
      targets: [
        {
          accountId: UUID,
          format: 'PHOTO',
          captionOverride: 'Só no Instagram',
          options: {},
          firstCommentOverride: '#saude',
        },
        {
          accountId: UUID2,
          format: 'VIDEO',
          captionOverride: null,
          options: { title: 'Dica', privacy: 'UNLISTED' },
          firstCommentOverride: null,
        },
      ],
      categoryId: UUID,
    });
    expect(result.body.schedule).toBeUndefined();
    expect(result.tagNames).toEqual(['Saúde', 'dicas']);
    expect(CreatePostBody.safeParse(result.body).success).toBe(true);
  });

  it('[MCP-03.1] rascunho sem data fica sem dia; opções do TikTok e do Facebook vão com os nomes do composer', () => {
    const input = McpPostInput.parse({
      contas: [
        { conta_id: UUID, formato: 'VIDEO', tiktok: { privacidade: 'SO_EU', permitir_dueto: true } },
        { conta_id: UUID2, formato: 'LINK', facebook: { link: 'https://exemplo.com.br' } },
      ],
    });
    const result = mcpPostToCreateBody(input, { timeZone: TZ, now: NOW });
    if (!result.ok) throw new Error('esperava ok');
    expect(result.body.plannedAt).toBeNull();
    expect(result.body.caption).toBe('');
    expect(result.body.targets[0]!.options).toEqual({
      privacy: 'SELF_ONLY',
      allowComments: true,
      allowDuet: true,
      allowStitch: false,
      brandContent: false,
      brandOrganic: false,
    });
    expect(result.body.targets[1]!.options).toEqual({ link: 'https://exemplo.com.br' });
    expect(result.body).not.toHaveProperty('categoryId');
    expect(CreatePostBody.safeParse(result.body).success).toBe(true);
  });

  it('[MCP-03.2] agendar manda schedule.at com pelo menos 15 min de antecedência', () => {
    const ok = mcpPostToCreateBody(
      McpPostInput.parse({ ...post, modo: 'agendar', data: '2027-01-05', hora: '09:15' }),
      {
        timeZone: TZ,
        now: NOW,
      },
    );
    expect(ok.ok && ok.body.schedule).toEqual({ at: '2027-01-05T12:15:00.000Z' });

    const soon = mcpPostToCreateBody(
      McpPostInput.parse({ ...post, modo: 'agendar', data: '2027-01-05', hora: '09:14' }),
      {
        timeZone: TZ,
        now: NOW,
      },
    );
    expect(soon).toEqual({
      ok: false,
      error: {
        codigo: 'MCP_SCHEDULE_TOO_SOON',
        mensagem: MCP_ERROR_MESSAGES.MCP_SCHEDULE_TOO_SOON,
        campo: 'hora',
      },
    });
  });

  it('[MCP-03.2] agendar sem data e hora, ou só uma das duas, é recusado', () => {
    const { data: _d, hora: _h, ...semHorario } = post;
    expect(McpPostInput.safeParse({ ...semHorario, modo: 'agendar' }).success).toBe(false);
    expect(McpPostInput.safeParse({ ...post, hora: undefined }).success).toBe(false);
    expect(McpPostInput.safeParse({ ...post, hora: '24:00' }).success).toBe(false);
    expect(McpPostInput.safeParse({ ...post, data: '2027-02-30' }).success).toBe(false);
    expect(McpPostInput.safeParse({ ...post, modo: 'publicar_agora' }).success).toBe(false);
  });

  it('[MCP-03.1] campos desconhecidos, conta sem formato, opções de duas redes e mais de 10 tags são recusados', () => {
    expect(McpPostInput.safeParse({ ...post, publicar: true }).success).toBe(false);
    expect(McpPostInput.safeParse({ ...post, contas: [{ conta_id: UUID }] }).success).toBe(false);
    expect(McpPostInput.safeParse({ ...post, contas: [] }).success).toBe(false);
    expect(
      McpPostInput.safeParse({
        ...post,
        contas: [{ conta_id: UUID, formato: 'VIDEO', youtube: {}, tiktok: {} }],
      }).success,
    ).toBe(false);
    expect(
      McpPostInput.safeParse({ ...post, tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }).success,
    ).toBe(false);
    expect(
      McpPostInput.safeParse({ ...post, midia_ids: Array.from({ length: 11 }, () => UUID) }).success,
    ).toBe(false);
  });

  it('[MCP-03.1] horário que não existe no fuso vira o primeiro minuto válido depois', () => {
    // 2018-11-04 00:00 não existiu em São Paulo (início do horário de verão).
    const result = mcpPostToCreateBody(McpPostInput.parse({ ...post, data: '2018-11-04', hora: '00:30' }), {
      timeZone: TZ,
      now: new Date('2018-01-01T00:00:00Z'),
    });
    expect(result.ok && result.body.plannedAt).toBe('2018-11-04T03:00:00.000Z');
  });
});

describe('[MCP-03.4] lote', () => {
  it('[MCP-03.4] aceita de 1 a 31 posts, cada um validado depois sozinho', () => {
    const one = { contas: [{ conta_id: UUID, formato: 'PHOTO' }] };
    expect(McpCriarPostsEmLoteArgs.safeParse({ subconta_id: UUID, posts: [one] }).success).toBe(true);
    expect(
      McpCriarPostsEmLoteArgs.safeParse({
        subconta_id: UUID,
        posts: Array.from({ length: MCP_BATCH_MAX }, () => one),
      }).success,
    ).toBe(true);
    expect(McpCriarPostsEmLoteArgs.safeParse({ subconta_id: UUID, posts: [] }).success).toBe(false);
    expect(
      McpCriarPostsEmLoteArgs.safeParse({ subconta_id: UUID, posts: Array.from({ length: 32 }, () => one) })
        .success,
    ).toBe(false);
    // Um item ruim não recusa o lote na forma: a ferramenta devolve o índice e o motivo.
    expect(
      McpCriarPostsEmLoteArgs.safeParse({ subconta_id: UUID, posts: [one, { contas: [] }] }).success,
    ).toBe(true);
  });
});

describe('[MCP-03.6] editar_post', () => {
  it('[MCP-03.6] exige a versão e ao menos um campo; converte para UpdatePostBody', () => {
    expect(McpEditarPostArgs.safeParse({ subconta_id: UUID, post_id: UUID2, versao: 3 }).success).toBe(false);
    expect(McpEditarPostArgs.safeParse({ subconta_id: UUID, post_id: UUID2, legenda: 'x' }).success).toBe(
      false,
    );
    const input = McpEditarPostArgs.parse({
      subconta_id: UUID,
      post_id: UUID2,
      versao: 3,
      legenda: 'Nova',
      primeiro_comentario: '',
      data: '2027-01-10',
      hora: '08:00',
      tags: ['a'],
    });
    const result = mcpEditToUpdate(input, { timeZone: TZ });
    expect(result.update).toEqual({ version: 3, caption: 'Nova', firstComment: null });
    expect(UpdatePostBody.safeParse(result.update).success).toBe(true);
    expect(result.at?.toISOString()).toBe('2027-01-10T11:00:00.000Z');
    expect(result.categoryId).toBeUndefined();
    expect(result.tagNames).toEqual(['a']);
  });
});

describe('[MCP-03.0] enviar_midia', () => {
  it('[MCP-03.0] exatamente um entre base64 e url https', () => {
    const base = { subconta_id: UUID, nome: 'post.jpg' };
    expect(McpEnviarMidiaArgs.safeParse({ ...base, conteudo_base64: 'aGVsbG8=' }).success).toBe(true);
    expect(McpEnviarMidiaArgs.safeParse({ ...base, url: 'https://exemplo.com.br/a.jpg' }).success).toBe(true);
    expect(McpEnviarMidiaArgs.safeParse(base).success).toBe(false);
    expect(
      McpEnviarMidiaArgs.safeParse({
        ...base,
        conteudo_base64: 'aGVsbG8=',
        url: 'https://exemplo.com.br/a.jpg',
      }).success,
    ).toBe(false);
    expect(McpEnviarMidiaArgs.safeParse({ ...base, url: 'http://exemplo.com.br/a.jpg' }).success).toBe(false);
    expect(McpEnviarMidiaArgs.safeParse({ ...base, url: 'ftp://exemplo.com.br/a.jpg' }).success).toBe(false);
    expect(McpEnviarMidiaArgs.safeParse({ ...base, conteudo_base64: 'não é base64!' }).success).toBe(false);
  });

  it('[MCP-03.0] base64 até 8 MB decodificados', () => {
    const eightMb = 8 * 1024 * 1024;
    const max = 'A'.repeat(Math.floor(eightMb / 3) * 4) + 'AAA=';
    expect(base64DecodedBytes(max)).toBeLessThanOrEqual(eightMb);
    expect(
      McpEnviarMidiaArgs.safeParse({ subconta_id: UUID, nome: 'a.jpg', conteudo_base64: max }).success,
    ).toBe(true);
    const over = 'A'.repeat(Math.ceil(eightMb / 3) * 4 + 4);
    expect(
      McpEnviarMidiaArgs.safeParse({ subconta_id: UUID, nome: 'a.jpg', conteudo_base64: over }).success,
    ).toBe(false);
    expect(base64DecodedBytes('aGVsbG8=')).toBe(5);
  });
});

describe('[MCP-02.5] ver_calendario', () => {
  it('[MCP-02.5] intervalo de até 62 dias', () => {
    expect(
      McpVerCalendarioArgs.safeParse({ subconta_id: UUID, de: '2027-01-01', ate: '2027-03-03' }).success,
    ).toBe(true);
    expect(
      McpVerCalendarioArgs.safeParse({ subconta_id: UUID, de: '2027-01-01', ate: '2027-03-04' }).success,
    ).toBe(false);
    expect(
      McpVerCalendarioArgs.safeParse({ subconta_id: UUID, de: '2027-01-02', ate: '2027-01-01' }).success,
    ).toBe(false);
  });
});

describe('[MCP-02.7] regras das redes', () => {
  it('[MCP-02.7] só as redes pedidas, na ordem fixa, com os limites do POST_RULES', () => {
    const rules = mcpNetworkRules(['YOUTUBE', 'INSTAGRAM']);
    expect(rules.map((rule) => rule.rede)).toEqual(['INSTAGRAM', 'YOUTUBE']);
    const photo = rules[0]!.formatos.find((format) => format.formato === 'PHOTO')!;
    expect(photo.legenda).toMatchObject({ maximo: 2200, hashtags: 30, mencoes: 20 });
    expect(photo.midia).toMatchObject({ minimo: 1, maximo: 1, proporcao: { minima: 0.8, maxima: 1.91 } });
    expect(rules[0]!.primeiro_comentario).toEqual({ maximo: 2200, hashtags: 30, mencoes: 20 });
    expect(rules[1]!.primeiro_comentario).toBeNull();
    expect(mcpNetworkRules([])).toEqual([]);
  });
});

describe('[MCP-04.1] instruções para o Claude', () => {
  const location = { id: UUID, name: 'Clínica Sorriso', timezone: TZ, approvalMode: 'INTERNAL' as const };

  it('[MCP-04.1] traz o conector, o id, o fuso, a aprovação, as redes e as regras', () => {
    const text = buildMcpInstructions({
      connectorUrl: 'https://app.exemplo.com.br/api/mcp',
      location,
      platforms: ['INSTAGRAM', 'FACEBOOK'],
    });
    expect(text).toContain('https://app.exemplo.com.br/api/mcp');
    expect(text).toContain(`subconta_id): ${UUID}`);
    expect(text).toContain(`Use sempre o subconta_id ${UUID}`);
    expect(text).toContain('Clínica Sorriso');
    expect(text).toContain(TZ);
    expect(text).toContain('exige aprovação (Interna)');
    expect(text).toContain('Redes conectadas: Facebook, Instagram.');
    expect(text).toContain('carrossel (CAROUSEL)');
    expect(text).toContain('até 30 hashtags');
    expect(text).toContain('15 minutos');
    expect(text).not.toContain('YouTube');
  });

  it('[MCP-04.1] sem redes e sem aprovação', () => {
    const text = buildMcpInstructions({
      connectorUrl: 'https://app.exemplo.com.br/api/mcp',
      location: { ...location, approvalMode: 'NONE' },
      platforms: [],
    });
    expect(text).toContain('nenhuma ainda');
    expect(text).toContain('não exige aprovação');
  });

  it('[MCP-03.1] link do post no CRM', () => {
    expect(mcpPostUrl('https://app.exemplo.com.br/', UUID, UUID2)).toBe(
      `https://app.exemplo.com.br/l/${UUID}/posts/${UUID2}`,
    );
  });
});
