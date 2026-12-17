import { describe, expect, it } from 'vitest';
import { mapImportHeader, readImportCsv } from './csv.js';
import {
  CATEGORY_COLOR_HEX,
  CATEGORY_COLOR_LABELS,
  CATEGORY_COLORS,
  LABEL_ERROR_CODES,
  LABEL_ERROR_MESSAGES,
  LABEL_ERROR_STATUS,
  labelKey,
  POST_ORIGIN_LABELS,
  POST_ORIGINS,
  postOriginOf,
  splitImportTags,
} from './labels.js';
import { can } from './permissions.js';
import { BULK_FAILURE_CODES, BULK_FAILURE_MESSAGES } from './posts.js';
import { RATE_LIMITS } from './rate-limits.js';
import { AUDIT_ACTIONS } from './schemas/audit.js';
import {
  CategoryBody,
  CategoryUpdateBody,
  LabelFilter,
  PostLabelsBody,
  TagBody,
  TagResolveBody,
} from './schemas/labels.js';
import { ImportRow } from './schemas/loop.js';
import { MetricsBreakdownQuery, MetricsFilter, MetricsPostsQuery } from './schemas/metrics.js';
import { BulkBody, CalendarQuery, CreatePostBody, ListPostsQuery } from './schemas/posts.js';
import { MetricsExportQuery } from './schemas/reports.js';

const ID_A = '0b5f1f5e-8f3a-4b52-9d0e-0e5b2a1c3d4e';
const ID_B = '6c1d2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

describe('[CAT-01.1] chave do nome', () => {
  it('[CAT-01.1] sem acentos, minúsculas e espaços colapsados', () => {
    expect(labelKey('  Dica   de Saúde ')).toBe('dica de saude');
    expect(labelKey('INSTITUCIONAL')).toBe(labelKey('institucional'));
    expect(labelKey('Coração\tFeliz')).toBe('coracao feliz');
    expect(labelKey('   ')).toBe('');
  });

  it('[CAT-01.1] paleta fixa de 8 cores com rótulo e cor', () => {
    expect(CATEGORY_COLORS).toHaveLength(8);
    for (const color of CATEGORY_COLORS) {
      expect(CATEGORY_COLOR_LABELS[color]).toBeTruthy();
      expect(CATEGORY_COLOR_HEX[color]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('[CAT-01.1] categoria: nome de 1 a 40 e cor da paleta', () => {
    expect(CategoryBody.parse({ name: ' Depoimento ', color: 'BLUE' })).toEqual({
      name: 'Depoimento',
      color: 'BLUE',
    });
    expect(CategoryBody.safeParse({ name: '', color: 'BLUE' }).success).toBe(false);
    expect(CategoryBody.safeParse({ name: 'x'.repeat(41), color: 'BLUE' }).success).toBe(false);
    expect(CategoryBody.safeParse({ name: 'Ok', color: 'PINK' }).success).toBe(false);
    expect(CategoryBody.safeParse({ name: 'Ok', color: 'BLUE', extra: 1 }).success).toBe(false);
  });

  it('[CAT-01.2] edição parcial com ao menos um campo, incluindo arquivar', () => {
    expect(CategoryUpdateBody.parse({ archived: true })).toEqual({ archived: true });
    expect(CategoryUpdateBody.safeParse({}).success).toBe(false);
  });
});

describe('[CAT-02.1] tags', () => {
  it('[CAT-02.1] tira o # inicial e confere 1 a 40', () => {
    expect(TagBody.parse({ name: ' #cardiologia ' })).toEqual({ name: 'cardiologia' });
    expect(TagBody.safeParse({ name: '#' }).success).toBe(false);
    expect(TagBody.safeParse({ name: 'x'.repeat(41) }).success).toBe(false);
  });

  it('[CAT-02.1] resolve de 1 a 10 nomes', () => {
    expect(TagResolveBody.safeParse({ names: [] }).success).toBe(false);
    expect(TagResolveBody.parse({ names: ['#a', 'b'] })).toEqual({ names: ['a', 'b'] });
    expect(TagResolveBody.safeParse({ names: Array(11).fill('a') }).success).toBe(false);
  });

  it('[CAT-02.3] até 10 tags por post, sem repetir', () => {
    expect(PostLabelsBody.parse({ categoryId: null, tagIds: [] })).toEqual({ categoryId: null, tagIds: [] });
    expect(PostLabelsBody.safeParse({ categoryId: ID_A, tagIds: ids(10) }).success).toBe(true);
    expect(PostLabelsBody.safeParse({ categoryId: ID_A, tagIds: ids(11) }).success).toBe(false);
    expect(PostLabelsBody.safeParse({ categoryId: null, tagIds: [ID_A, ID_A] }).success).toBe(false);
  });

  it('[CAT-02.3] erros novos com status e mensagem pt-BR', () => {
    for (const code of LABEL_ERROR_CODES) {
      expect(LABEL_ERROR_MESSAGES[code]).toBeTruthy();
      expect([404, 409, 422]).toContain(LABEL_ERROR_STATUS[code]);
    }
    expect(LABEL_ERROR_STATUS.CATEGORY_ARCHIVED).toBe(422);
    expect(LABEL_ERROR_STATUS.TAG_LIMIT_REACHED).toBe(409);
  });
});

describe('[CAT-03.1] marcação na criação e em massa', () => {
  const target = { accountId: ID_A, format: 'PHOTO' };

  it('[CAT-03.1] o post novo aceita categoria e tags', () => {
    const parsed = CreatePostBody.parse({ targets: [target], categoryId: ID_A, tagIds: [ID_B] });
    expect(parsed.categoryId).toBe(ID_A);
    expect(parsed.tagIds).toEqual([ID_B]);
    expect(CreatePostBody.parse({ targets: [target] }).categoryId).toBeUndefined();
  });

  it('[CAT-03.5] "Definir categoria" e "Adicionar tags"', () => {
    expect(BulkBody.safeParse({ action: 'SET_CATEGORY', postIds: [ID_A], categoryId: null }).success).toBe(
      true,
    );
    expect(BulkBody.safeParse({ action: 'SET_CATEGORY', postIds: [ID_A] }).success).toBe(false);
    expect(BulkBody.safeParse({ action: 'ADD_TAGS', postIds: [ID_A], tagIds: [ID_B] }).success).toBe(true);
    expect(BulkBody.safeParse({ action: 'ADD_TAGS', postIds: [ID_A], tagIds: [] }).success).toBe(false);
    expect(BULK_FAILURE_CODES).toContain('POST_TAG_LIMIT');
    expect(BULK_FAILURE_MESSAGES.POST_TAG_LIMIT).toBeTruthy();
  });
});

describe('[CAT-03.4] importação CSV', () => {
  it('[CAT-03.4] cabeçalho aceita categoria/category e tags/etiquetas', () => {
    expect(
      mapImportHeader(['data', 'hora', 'contas', 'legenda', 'Categoria', 'Etiquetas']).columns,
    ).toMatchObject({
      category: 4,
      tags: 5,
    });
    expect(mapImportHeader(['category', 'tags']).columns).toEqual({ category: 0, tags: 1 });
  });

  it('[CAT-03.4] lê as colunas e separa as tags por |', () => {
    const result = readImportCsv(
      'data;hora;contas;legenda;categoria;tags\n01/02/2027;09:00;x;oi;Dica;#a| b |A|\n',
    );
    expect(result.ok && result.rows[0]).toMatchObject({ category: 'Dica', tags: '#a| b |A|' });
    expect(splitImportTags('#a| b |A|')).toEqual(['a', 'b']);
    expect(ImportRow.parse({ line: 2, date: '', time: '', accounts: '', caption: '' })).toMatchObject({
      category: '',
      tags: '',
    });
  });
});

describe('[CAT-03.6] origem do post', () => {
  it('[CAT-03.6] precedência Fila → Recorrente → CSV → Composer', () => {
    expect(postOriginOf({ queueId: 'q', seriesId: 's', importId: 'i' })).toBe('QUEUE');
    expect(postOriginOf({ queueId: null, seriesId: 's', importId: 'i' })).toBe('RECURRING');
    expect(postOriginOf({ queueId: null, seriesId: null, importId: 'i' })).toBe('CSV');
    expect(postOriginOf({ queueId: null, seriesId: null, importId: null })).toBe('COMPOSER');
    for (const origin of POST_ORIGINS) expect(POST_ORIGIN_LABELS[origin]).toBeTruthy();
  });
});

describe('[CAT-04.2] filtros', () => {
  it('[CAT-04.2] lista por vírgula, NONE, tetos e sem repetir', () => {
    expect(LabelFilter.parse({ categoryIds: `${ID_A},NONE`, tagIds: ID_B, origins: 'CSV,QUEUE' })).toEqual({
      categoryIds: [ID_A, 'NONE'],
      tagIds: [ID_B],
      origins: ['CSV', 'QUEUE'],
    });
    expect(LabelFilter.safeParse({ categoryIds: [...ids(51), 'NONE'] }).success).toBe(false);
    expect(LabelFilter.safeParse({ categoryIds: [...ids(50), 'NONE'] }).success).toBe(true);
    expect(LabelFilter.safeParse({ tagIds: ids(21) }).success).toBe(false);
    expect(LabelFilter.safeParse({ origins: 'CSV,CSV' }).success).toBe(false);
    expect(LabelFilter.safeParse({ origins: 'NATIVE' }).success).toBe(false);
    expect(LabelFilter.safeParse({ categoryIds: 'abc' }).success).toBe(false);
  });

  it('[CAT-04.2] calendário e lista aceitam os filtros', () => {
    const q = { from: '2027-01-01', to: '2027-01-31', categoryIds: 'NONE', origins: 'COMPOSER' };
    expect(CalendarQuery.parse(q)).toMatchObject({ categoryIds: ['NONE'], origins: ['COMPOSER'] });
    expect(ListPostsQuery.parse(q)).toMatchObject({ categoryIds: ['NONE'], origins: ['COMPOSER'] });
  });

  it('[CAT-05.1] filtros e "Desempenho por" nas métricas', () => {
    const q = { from: '2027-01-01', to: '2027-01-31', tagIds: ID_A };
    expect(MetricsFilter.parse(q).tagIds).toEqual([ID_A]);
    expect(MetricsPostsQuery.parse(q).tagIds).toEqual([ID_A]);
    expect(MetricsExportQuery.parse(q).tagIds).toEqual([ID_A]);
    expect(MetricsBreakdownQuery.parse({ ...q, dimension: 'TAG' }).dimension).toBe('TAG');
    expect(MetricsBreakdownQuery.safeParse(q).success).toBe(false);
    expect(MetricsBreakdownQuery.safeParse({ ...q, dimension: 'HOUR' }).success).toBe(false);
  });
});

describe('[CAT-06.1] acesso, auditoria e limites', () => {
  it('[CAT-06.1] EDITOR cria e marca; arquivar e apagar ficam com MANAGER', () => {
    const editor = { agencyRole: 'MEMBER', locationRole: 'EDITOR' } as const;
    const viewer = { agencyRole: 'MEMBER', locationRole: 'VIEWER' } as const;
    expect(can(editor, 'POSTS_EDIT')).toBe(true);
    expect(can(editor, 'POSTS_PUBLISH')).toBe(false);
    expect(can(viewer, 'POSTS_VIEW')).toBe(true);
    expect(can(viewer, 'POSTS_EDIT')).toBe(false);
  });

  it('[CAT-06.3] as rotas novas usam limites nomeados existentes', () => {
    for (const name of ['metrics_read', 'posts_write', 'posts_bulk'] as const) {
      expect(RATE_LIMITS[name].limit).toBeGreaterThan(0);
    }
  });

  it('[CAT-01.1] ações de auditoria novas', () => {
    expect(AUDIT_ACTIONS).toEqual(
      expect.arrayContaining([
        'category.created',
        'category.updated',
        'category.archived',
        'category.unarchived',
        'category.deleted',
        'tag.created',
        'tag.renamed',
        'tag.deleted',
        'post.labels_changed',
      ]),
    );
  });
});
