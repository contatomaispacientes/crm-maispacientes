import { describe, expect, it } from 'vitest';
import {
  addDays,
  fromZonedParts,
  localDate,
  monthGrid,
  shiftInstant,
  weekStart,
  zonedParts,
} from './date.js';
import {
  COMMENT_RULES,
  effectiveComment,
  POST_RULES_VERSION,
  suggestFormat,
  validateComment,
} from './post-rules.js';
import {
  BULK_FAILURE_CODES,
  BULK_FAILURE_MESSAGES,
  BULK_MAX_POSTS,
  POST_CONFLICT_WINDOW_MIN,
} from './posts.js';
import { RATE_LIMITS } from './rate-limits.js';
import { BulkBody, CalendarQuery, ConflictsQuery, ListPostsQuery } from './schemas/posts.js';
import { normalizeSearch } from './search.js';
import { COMMENT_SCOPES, hasCommentScopes, REQUIRED_SCOPES } from './social.js';

const NY = 'America/New_York';
const SP = 'America/Sao_Paulo';
const iso = (date: Date) => date.toISOString();
const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('[CMP-01.3] datas no fuso da sub-conta', () => {
  it('[CMP-01.3] partes de parede em São Paulo (UTC−3)', () => {
    expect(zonedParts(Date.parse('2026-12-14T12:30:00Z'), SP)).toEqual({
      year: 2026,
      month: 12,
      day: 14,
      hour: 9,
      minute: 30,
      weekday: 1,
    });
  });

  it('[CMP-01.3] partes de parede viram o mesmo instante', () => {
    const wall = { year: 2026, month: 12, day: 14, hour: 9, minute: 30 };
    expect(iso(fromZonedParts(wall, SP))).toBe('2026-12-14T12:30:00.000Z');
    expect(iso(fromZonedParts(wall, NY))).toBe('2026-12-14T14:30:00.000Z');
  });

  it('[CMP-01.3] horário de verão em Nova York: antes e depois da virada', () => {
    expect(iso(fromZonedParts({ year: 2027, month: 3, day: 13, hour: 9, minute: 0 }, NY))).toBe(
      '2027-03-13T14:00:00.000Z',
    );
    expect(iso(fromZonedParts({ year: 2027, month: 3, day: 15, hour: 9, minute: 0 }, NY))).toBe(
      '2027-03-15T13:00:00.000Z',
    );
  });

  it('[CMP-01.3] horário que não existe (02:30 no dia da virada) vira o primeiro minuto válido: 03:00', () => {
    const instant = fromZonedParts({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, NY);
    expect(iso(instant)).toBe('2027-03-14T07:00:00.000Z');
    expect(zonedParts(instant, NY)).toMatchObject({ hour: 3, minute: 0 });
  });

  it('[CMP-01.3] horário repetido (01:30 na volta do horário de verão) fica com o primeiro', () => {
    expect(iso(fromZonedParts({ year: 2027, month: 11, day: 7, hour: 1, minute: 30 }, NY))).toBe(
      '2027-11-07T05:30:00.000Z',
    );
  });

  it('[CMP-01.3] data local muda com o fuso perto da meia-noite', () => {
    const instant = Date.parse('2026-12-15T01:30:00Z');
    expect(localDate(instant, SP)).toBe('2026-12-14');
    expect(localDate(instant, 'UTC')).toBe('2026-12-15');
  });
});

describe('[CMP-01.6] grade do calendário', () => {
  it('[CMP-01.6] soma dias atravessando mês e ano', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('[CMP-01.6] a semana começa no domingo', () => {
    expect(weekStart('2026-12-14')).toBe('2026-12-13'); // segunda → domingo anterior
    expect(weekStart('2026-12-13')).toBe('2026-12-13'); // domingo → ele mesmo
    expect(weekStart('2027-01-02')).toBe('2026-12-27'); // sábado, virando o ano
  });

  it('[CMP-01.6] grade do mês tem 42 dias a partir do domingo', () => {
    const grid = monthGrid(2026, 12);
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe('2026-11-29');
    expect(grid[41]).toBe('2027-01-09');
    expect(grid).toContain('2026-12-01');
    expect(grid).toContain('2026-12-31');
  });
});

describe('[CMP-09.1] [CMP-10.2] deslocar horários', () => {
  it('[CMP-10.2] em dias mantém a hora local atravessando o horário de verão', () => {
    const before = fromZonedParts({ year: 2027, month: 3, day: 13, hour: 9, minute: 0 }, NY);
    const after = shiftInstant(before, 2, 'DAYS', NY);
    expect(zonedParts(after, NY)).toMatchObject({ day: 15, hour: 9, minute: 0 });
    expect(after.getTime() - before.getTime()).toBe((48 - 1) * 3_600_000);
  });

  it('[CMP-10.2] em horas soma tempo absoluto (a hora de parede pula na virada)', () => {
    const before = fromZonedParts({ year: 2027, month: 3, day: 14, hour: 1, minute: 0 }, NY);
    const after = shiftInstant(before, 2, 'HOURS', NY);
    expect(after.getTime() - before.getTime()).toBe(2 * 3_600_000);
    expect(zonedParts(after, NY)).toMatchObject({ hour: 4, minute: 0 });
  });

  it('[CMP-10.2] para trás em dias e em minutos', () => {
    const base = fromZonedParts({ year: 2027, month: 1, day: 1, hour: 10, minute: 15 }, SP);
    expect(zonedParts(shiftInstant(base, -1, 'DAYS', SP), SP)).toMatchObject({
      year: 2026,
      month: 12,
      day: 31,
      hour: 10,
      minute: 15,
    });
    expect(zonedParts(shiftInstant(base, -30, 'MINUTES', SP), SP)).toMatchObject({ hour: 9, minute: 45 });
  });

  it('[CMP-09.1] mover para outro dia mantém a hora local mesmo caindo num horário pulado', () => {
    const before = fromZonedParts({ year: 2027, month: 3, day: 13, hour: 2, minute: 30 }, NY);
    const after = shiftInstant(before, 1, 'DAYS', NY);
    expect(zonedParts(after, NY)).toMatchObject({ day: 14, hour: 3, minute: 0 });
  });
});

describe('[CMP-03.2] busca sem acentos nem maiúsculas', () => {
  it('[CMP-03.2] normaliza texto e termo do mesmo jeito', () => {
    expect(normalizeSearch('Promoção de VERÃO — Clínica São José')).toBe(
      'promocao de verao — clinica sao jose',
    );
    expect(normalizeSearch('ÇÃO')).toBe(normalizeSearch('cao'));
  });

  it('[CMP-03.2] termo da busca tem de 3 a 100 caracteres', () => {
    const base = { from: '2026-12-01', to: '2026-12-31' };
    expect(CalendarQuery.safeParse({ ...base, q: 'ab' }).success).toBe(false);
    expect(CalendarQuery.safeParse({ ...base, q: '  ab  ' }).success).toBe(false);
    expect(CalendarQuery.safeParse({ ...base, q: 'abc' }).success).toBe(true);
    expect(CalendarQuery.safeParse({ ...base, q: 'a'.repeat(101) }).success).toBe(false);
    expect(CalendarQuery.safeParse({ ...base, q: 'abc\u0000' }).success).toBe(false);
  });
});

describe('[CMP-11.2] regras do primeiro comentário', () => {
  it('[CMP-11.2] Instagram até 2.200 caracteres', () => {
    expect(validateComment('INSTAGRAM', 'a'.repeat(2200))).toEqual([]);
    expect(validateComment('INSTAGRAM', 'a'.repeat(2201))).toEqual([
      expect.objectContaining({ code: 'COMMENT_TOO_LONG', field: 'firstComment' }),
    ]);
  });

  it('[CMP-11.2] Facebook até 8.000 caracteres', () => {
    expect(validateComment('FACEBOOK', 'a'.repeat(8000))).toEqual([]);
    expect(validateComment('FACEBOOK', 'a'.repeat(8001))[0]).toMatchObject({
      code: 'COMMENT_TOO_LONG',
      message: 'O comentário tem 8.001 caracteres; o Facebook aceita até 8.000',
    });
  });

  it('[CMP-11.2] emoji conta como um caractere', () => {
    expect(validateComment('INSTAGRAM', '😀'.repeat(2200))).toEqual([]);
  });

  it('[CMP-11.2] hashtags e menções só contam no Instagram', () => {
    const tags = Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(' ');
    const mentions = Array.from({ length: 21 }, (_, i) => `@perfil${i}`).join(' ');
    expect(validateComment('INSTAGRAM', tags)[0]).toMatchObject({
      code: 'TOO_MANY_HASHTAGS',
      field: 'firstComment',
    });
    expect(validateComment('INSTAGRAM', mentions)[0]).toMatchObject({
      code: 'TOO_MANY_MENTIONS',
      field: 'firstComment',
    });
    expect(validateComment('FACEBOOK', tags)).toEqual([]);
  });

  it('[CMP-11.2] TikTok e YouTube ignoram o comentário; vazio não é problema', () => {
    expect(COMMENT_RULES.TIKTOK).toBeUndefined();
    expect(COMMENT_RULES.YOUTUBE).toBeUndefined();
    expect(validateComment('TIKTOK', 'a'.repeat(10_000))).toEqual([]);
    expect(validateComment('YOUTUBE', 'a'.repeat(10_000))).toEqual([]);
    expect(validateComment('INSTAGRAM', '   ')).toEqual([]);
  });

  it('[CMP-11.2] versão das regras atualizada na conferência da spec 03', () => {
    expect(POST_RULES_VERSION).toBe('2026-12-14');
  });
});

describe('[CMP-11.5] permissão para comentar', () => {
  it('[CMP-11.5] escopos de comentário por provedor e rede', () => {
    expect(hasCommentScopes('META_FACEBOOK', 'FACEBOOK', ['pages_manage_engagement'])).toBe(true);
    expect(hasCommentScopes('META_FACEBOOK', 'INSTAGRAM', ['instagram_manage_comments'])).toBe(true);
    expect(hasCommentScopes('META_INSTAGRAM', 'INSTAGRAM', ['instagram_manage_comments'])).toBe(true);
    expect(hasCommentScopes('META_FACEBOOK', 'FACEBOOK', [...REQUIRED_SCOPES.META_FACEBOOK])).toBe(false);
    expect(hasCommentScopes('TIKTOK', 'TIKTOK', [...REQUIRED_SCOPES.TIKTOK])).toBe(false);
  });

  it('[CMP-11.5] escopos de comentário ficam fora dos obrigatórios', () => {
    for (const byPlatform of Object.values(COMMENT_SCOPES)) {
      for (const scopes of Object.values(byPlatform ?? {})) {
        for (const scope of scopes ?? []) {
          for (const required of Object.values(REQUIRED_SCOPES)) expect(required).not.toContain(scope);
        }
      }
    }
  });
});

describe('formato sugerido pela mídia (design da spec 03, Regra 8.1)', () => {
  const image = { kind: 'IMAGE' as const };
  const video = { kind: 'VIDEO' as const };

  it.each([
    ['INSTAGRAM', [image], 'PHOTO'],
    ['INSTAGRAM', [video], 'REEL'],
    ['INSTAGRAM', [image, video], 'CAROUSEL'],
    ['INSTAGRAM', [], 'PHOTO'],
    ['FACEBOOK', [], 'TEXT'],
    ['FACEBOOK', [image, image], 'PHOTO'],
    ['FACEBOOK', [video], 'VIDEO'],
    ['TIKTOK', [video], 'VIDEO'],
    ['YOUTUBE', [video], 'VIDEO'],
  ] as const)('[CMP-04.3] %s com %j → %s', (platform, media, format) => {
    expect(suggestFormat(platform, media)).toBe(format);
  });

  it('[CMP-04.3] Facebook sem mídia e com link → LINK', () => {
    expect(suggestFormat('FACEBOOK', [], { link: 'https://exemplo.com.br' })).toBe('LINK');
  });
});

describe('[CMP-01.3] consulta do calendário', () => {
  it('[CMP-01.3] até 42 dias, datas em ordem', () => {
    expect(CalendarQuery.safeParse({ from: '2026-11-29', to: '2027-01-09' }).success).toBe(true);
    expect(CalendarQuery.safeParse({ from: '2026-11-29', to: '2027-01-10' }).success).toBe(false);
    expect(CalendarQuery.safeParse({ from: '2026-12-02', to: '2026-12-01' }).success).toBe(false);
  });

  it('[CMP-01.3] strict, com filtros em lista separada por vírgula', () => {
    expect(CalendarQuery.safeParse({ from: '2026-12-01', to: '2026-12-31', extra: '1' }).success).toBe(false);
    const parsed = CalendarQuery.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      status: 'SCHEDULED,FAILED',
      accountIds: `${UUID_A},${UUID_B}`,
    });
    expect(parsed.status).toEqual(['SCHEDULED', 'FAILED']);
    expect(parsed.accountIds).toEqual([UUID_A, UUID_B]);
  });

  it('[CMP-03.1] filtro de contas: até 25, sem repetição', () => {
    const many = Array.from(
      { length: 26 },
      (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`,
    );
    expect(ListPostsQuery.safeParse({ accountIds: many.slice(0, 25) }).success).toBe(true);
    expect(ListPostsQuery.safeParse({ accountIds: many }).success).toBe(false);
    expect(ListPostsQuery.safeParse({ accountIds: [UUID_A, UUID_A] }).success).toBe(false);
    expect(ListPostsQuery.safeParse({ accountId: UUID_A }).success).toBe(false);
  });

  it('[CMP-02.5] conflitos pedem horário e contas', () => {
    expect(ConflictsQuery.safeParse({ at: '2026-12-14T09:00:00-03:00', accountIds: UUID_A }).success).toBe(
      true,
    );
    expect(ConflictsQuery.safeParse({ at: '2026-12-14T09:00:00-03:00' }).success).toBe(false);
    expect(POST_CONFLICT_WINDOW_MIN).toBe(60);
  });
});

describe('[CMP-10.2] [CMP-10.5] ações em massa', () => {
  it('[CMP-10.2] adiar exige quantidade diferente de zero e unidade', () => {
    const base = { action: 'SHIFT', postIds: [UUID_A] };
    expect(BulkBody.safeParse({ ...base, amount: 2, unit: 'DAYS' }).success).toBe(true);
    expect(BulkBody.safeParse({ ...base, amount: -30, unit: 'MINUTES' }).success).toBe(true);
    expect(BulkBody.safeParse({ ...base, amount: 0, unit: 'DAYS' }).success).toBe(false);
    expect(BulkBody.safeParse({ ...base, amount: 1.5, unit: 'HOURS' }).success).toBe(false);
    expect(BulkBody.safeParse({ ...base, amount: 2, unit: 'WEEKS' }).success).toBe(false);
  });

  it('[CMP-10.3] cancelar e apagar sem campos extras', () => {
    expect(BulkBody.safeParse({ action: 'CANCEL', postIds: [UUID_A] }).success).toBe(true);
    expect(BulkBody.safeParse({ action: 'DELETE', postIds: [UUID_A], amount: 1 }).success).toBe(false);
    expect(BulkBody.safeParse({ action: 'DELETE', postIds: [] }).success).toBe(false);
  });

  it('[CMP-10.5] o teto de 500 é do service: o schema aceita mais e só barra abuso', () => {
    expect(BULK_MAX_POSTS).toBe(500);
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`);
    expect(BulkBody.safeParse({ action: 'CANCEL', postIds: ids(501) }).success).toBe(true);
    expect(BulkBody.safeParse({ action: 'CANCEL', postIds: ids(5001) }).success).toBe(false);
  });

  it('[CMP-10.4] toda falha por post tem mensagem pt-BR', () => {
    for (const code of BULK_FAILURE_CODES) expect(BULK_FAILURE_MESSAGES[code]).toMatch(/\S/);
  });

  it('[CMP-NF4] posts_bulk: 10 ações por minuto por usuário e sub-conta', () => {
    expect(RATE_LIMITS.posts_bulk).toEqual({ limit: 10, ttlMs: 60_000, key: 'user+location' });
  });
});

describe('effectiveComment', () => {
  it('[CMP-11.1] o do destino vence o comentário-base; TikTok e YouTube não comentam', () => {
    expect(effectiveComment('INSTAGRAM', 'próprio', 'base')).toBe('próprio');
    expect(effectiveComment('FACEBOOK', null, 'base')).toBe('base');
    expect(effectiveComment('FACEBOOK', null, null)).toBe('');
    expect(effectiveComment('TIKTOK', 'próprio', 'base')).toBe('');
    expect(effectiveComment('YOUTUBE', null, 'base')).toBe('');
  });

  it('[CMP-11.2] sem espaços nas pontas: o validado é o enviado; só espaços conta como sem comentário', () => {
    expect(effectiveComment('INSTAGRAM', null, '  #saude \n')).toBe('#saude');
    expect(effectiveComment('INSTAGRAM', '   ', 'base')).toBe('');
    const atLimit = `  ${'a'.repeat(2200)}  `;
    expect(validateComment('INSTAGRAM', effectiveComment('INSTAGRAM', null, atLimit))).toEqual([]);
  });
});
