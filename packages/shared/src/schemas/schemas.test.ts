import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  AssetListQuerySchema,
  AssetUploadSchema,
  AuditQuerySchema,
  InviteAcceptSchema,
  InviteTokenSchema,
  LocationCreateSchema,
  LocationListQuerySchema,
  LocationUpdateSchema,
  LoginSchema,
  MemberUpsertSchema,
  PaginationSchema,
  TotpCodeSchema,
  TotpLoginSchema,
  UserInviteSchema,
  UserListQuerySchema,
  UserUpdateSchema,
} from './index.js';

const token = 'a'.repeat(43);
const uuid = '6f1c2b0e-8d4a-4c3b-9e2f-1a2b3c4d5e6f';

// Um exemplo válido de cada schema; o teste de "chave desconhecida" acrescenta um campo a ele.
const VALID: [string, ZodType, Record<string, unknown>][] = [
  ['LoginSchema', LoginSchema, { email: 'a@b.com', password: 'x' }],
  ['TotpCodeSchema', TotpCodeSchema, { code: '123456' }],
  ['TotpLoginSchema', TotpLoginSchema, { code: '123456', challengeToken: 'c'.repeat(40) }],
  ['InviteTokenSchema', InviteTokenSchema, { token }],
  ['InviteAcceptSchema', InviteAcceptSchema, { token, password: 'uma senha qualquer' }],
  ['UserInviteSchema', UserInviteSchema, { name: 'Ana Souza', email: 'ana@b.com', agencyRole: 'MEMBER' }],
  ['UserUpdateSchema', UserUpdateSchema, { name: 'Ana Souza' }],
  ['UserListQuerySchema', UserListQuerySchema, {}],
  ['MemberUpsertSchema', MemberUpsertSchema, { role: 'EDITOR' }],
  ['LocationCreateSchema', LocationCreateSchema, { name: 'Clínica A' }],
  ['LocationUpdateSchema', LocationUpdateSchema, { name: 'Clínica B' }],
  ['LocationListQuerySchema', LocationListQuerySchema, {}],
  ['PaginationSchema', PaginationSchema, {}],
  ['AssetUploadSchema', AssetUploadSchema, { fileName: 'foto.jpg', mime: 'image/jpeg', sizeBytes: 1000 }],
  ['AssetListQuerySchema', AssetListQuerySchema, {}],
  ['AuditQuerySchema', AuditQuerySchema, {}],
];

describe('[FND-08.1] schemas estritos', () => {
  it.each(VALID)('[FND-08.1] %s aceita um exemplo válido', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(true);
  });

  it.each(VALID)('[FND-08.1] %s rejeita chave desconhecida', (_name, schema, value) => {
    expect(schema.safeParse({ ...value, isAdmin: true }).success).toBe(false);
  });

  it.each(VALID)('[FND-08.1] %s rejeita __proto__ injetado', (_name, schema, value) => {
    // JSON.parse cria "__proto__" como chave própria, como chegaria num corpo de requisição.
    const polluted = JSON.parse('{"__proto__": {"agencyRole": "OWNER"}}') as Record<string, unknown>;
    for (const [key, field] of Object.entries(value)) polluted[key] = field;
    const result = schema.safeParse(polluted);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it('[FND-08.1] mensagens de validação saem em pt-BR', () => {
    const result = LoginSchema.safeParse({ email: 'não-é-email', password: 'x' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message.toLowerCase()).toMatch(/inválid/);
  });
});

describe('[FND-08.1] limites e formatos', () => {
  it('[FND-08.1] e-mail é normalizado (trim + minúsculas) e limitado a 254 caracteres', () => {
    expect(LoginSchema.parse({ email: '  Ana@B.COM ', password: 'x' }).email).toBe('ana@b.com');
    expect(LoginSchema.safeParse({ email: `${'a'.repeat(250)}@b.com`, password: 'x' }).success).toBe(false);
  });

  it('[FND-08.1] código TOTP tem exatamente 6 dígitos', () => {
    for (const code of ['12345', '1234567', '12345a', ' 123456']) {
      expect(TotpCodeSchema.safeParse({ code }).success).toBe(false);
    }
  });

  it('[FND-08.1] token de convite tem 43 caracteres base64url', () => {
    expect(InviteTokenSchema.safeParse({ token: `${'a'.repeat(42)}=` }).success).toBe(false);
    expect(InviteTokenSchema.safeParse({ token: 'a'.repeat(44) }).success).toBe(false);
    expect(InviteTokenSchema.safeParse({ token: `${'A-_'.repeat(14)}z` }).success).toBe(true);
  });

  it('[FND-08.1] nome de sub-conta e de usuário: 2 a 120 caracteres após trim', () => {
    expect(LocationCreateSchema.safeParse({ name: ' a ' }).success).toBe(false);
    expect(LocationCreateSchema.safeParse({ name: 'x'.repeat(121) }).success).toBe(false);
    expect(UserInviteSchema.safeParse({ name: 'A', email: 'a@b.com', agencyRole: 'MEMBER' }).success).toBe(
      false,
    );
  });

  it('[FND-08.1] texto livre recusa o byte nulo (o Postgres não aceita em colunas de texto)', () => {
    expect(LocationCreateSchema.safeParse({ name: 'Clínica\u0000A' }).success).toBe(false);
    expect(AssetListQuerySchema.safeParse({ search: 'foto\u0000' }).success).toBe(false);
    expect(
      AssetUploadSchema.safeParse({ fileName: 'a\u0000.jpg', mime: 'image/jpeg', sizeBytes: 1 }).success,
    ).toBe(false);
  });

  it('[FND-08.1] busca aceita texto com aspas e símbolos (é tratada como literal) até 100 caracteres', () => {
    expect(AssetListQuerySchema.parse({ search: "' OR 1=1 --" }).search).toBe("' OR 1=1 --");
    expect(AssetListQuerySchema.safeParse({ search: 'x'.repeat(101) }).success).toBe(false);
  });

  it('[FND-08.1] tamanho do upload é inteiro positivo', () => {
    for (const sizeBytes of [0, -1, 1.5, '100']) {
      expect(AssetUploadSchema.safeParse({ fileName: 'a.jpg', mime: 'image/jpeg', sizeBytes }).success).toBe(
        false,
      );
    }
  });

  it('[FND-08.1] paginação converte texto da query e limita pageSize a 100', () => {
    expect(PaginationSchema.parse({ page: '2', pageSize: '50' })).toEqual({ page: 2, pageSize: 50 });
    expect(PaginationSchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(PaginationSchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(PaginationSchema.safeParse({ page: '0' }).success).toBe(false);
  });

  it('[FND-08.1] atualização de usuário exige ao menos um campo', () => {
    expect(UserUpdateSchema.safeParse({}).success).toBe(false);
  });

  it('[FND-08.1] papéis só da lista fechada', () => {
    expect(UserInviteSchema.safeParse({ name: 'Ana', email: 'a@b.com', agencyRole: 'ROOT' }).success).toBe(
      false,
    );
    expect(MemberUpsertSchema.safeParse({ role: 'OWNER' }).success).toBe(false);
  });

  it('[FND-08.1] auditoria: datas ISO, ids uuid, ação no formato entidade.ação e período coerente', () => {
    expect(
      AuditQuerySchema.safeParse({ from: '2026-11-01', to: '2026-11-30', userId: uuid, action: 'auth.login' })
        .success,
    ).toBe(true);
    expect(AuditQuerySchema.safeParse({ from: '01/11/2026' }).success).toBe(false);
    expect(AuditQuerySchema.safeParse({ userId: '1 OR 1=1' }).success).toBe(false);
    expect(AuditQuerySchema.safeParse({ action: "auth.login'; DROP TABLE users; --" }).success).toBe(false);
    expect(AuditQuerySchema.safeParse({ from: '2026-11-30', to: '2026-11-01' }).success).toBe(false);
  });
});

describe('[FND-08.2] ordenação e filtros só de lista fechada', () => {
  it('[FND-08.2] ordenação de mídia aceita só os valores do enum', () => {
    expect(AssetListQuerySchema.parse({}).sort).toBe('created_desc');
    expect(AssetListQuerySchema.parse({ sort: 'size_desc' }).sort).toBe('size_desc');
    for (const sort of ['file_name', 'created_at; DROP TABLE assets', 'storage_key', 'createdAt']) {
      expect(AssetListQuerySchema.safeParse({ sort }).success).toBe(false);
    }
  });

  it('[FND-08.2] ordenação de usuários aceita só os valores do enum', () => {
    expect(UserListQuerySchema.parse({}).sort).toBe('name_asc');
    expect(UserListQuerySchema.safeParse({ sort: 'password_hash' }).success).toBe(false);
  });

  it('[FND-08.2] filtros de tipo e status aceitam só valores do enum', () => {
    expect(AssetListQuerySchema.safeParse({ kind: 'AUDIO' }).success).toBe(false);
    expect(UserListQuerySchema.safeParse({ status: 'DELETED' }).success).toBe(false);
    expect(LocationListQuerySchema.safeParse({ status: 'ALL' }).success).toBe(false);
  });
});

describe('[FND-04.3] fuso horário da sub-conta', () => {
  it('[FND-04.3] criação usa America/Sao_Paulo por padrão e rejeita fuso inválido', () => {
    expect(LocationCreateSchema.parse({ name: 'Clínica A' }).timezone).toBe('America/Sao_Paulo');
    expect(LocationCreateSchema.safeParse({ name: 'Clínica A', timezone: 'Brasil/Sao_Paulo' }).success).toBe(
      false,
    );
  });

  it('[FND-04.3] atualização não injeta o fuso padrão quando o campo não é enviado', () => {
    expect(LocationUpdateSchema.parse({ name: 'Clínica B' })).toEqual({ name: 'Clínica B' });
    expect(LocationUpdateSchema.safeParse({}).success).toBe(false);
  });
});
