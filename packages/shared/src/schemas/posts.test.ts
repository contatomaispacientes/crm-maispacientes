import { describe, expect, it } from 'vitest';
import {
  CreatePostBody,
  ListPostsQuery,
  POST_OPTIONS_SCHEMAS,
  ResolveOverdueBody,
  ScheduleInput,
  TargetInput,
  UpdatePostBody,
} from './posts.js';

const ACCOUNT = '3f0b8a52-6a1d-4c8e-9c1a-2b7d5e8f9a10';
const ACCOUNT_2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ASSET = 'a3bb189e-8bf9-4888-9912-ace4e6543002';

const target = (extra: Record<string, unknown> = {}) => ({ accountId: ACCOUNT, format: 'PHOTO', ...extra });

describe('[AGE-NF7] schemas de posts são estritos', () => {
  it('[AGE-NF7] recusam chave desconhecida no corpo, no destino e nas opções', () => {
    expect(CreatePostBody.safeParse({ targets: [target()], extra: 1 }).success).toBe(false);
    expect(CreatePostBody.safeParse({ targets: [target({ status: 'PUBLISHED' })] }).success).toBe(false);
    expect(TargetInput.safeParse(target({ options: { senha: 'x' } })).success).toBe(false);
    expect(UpdatePostBody.safeParse({ version: 1, status: 'DRAFT' }).success).toBe(false);
    expect(ListPostsQuery.safeParse({ orderBy: 'caption' }).success).toBe(false);
  });

  it('[AGE-NF7] aceita a união de opções de cada rede', () => {
    for (const options of [
      {},
      { link: 'https://exemplo.com.br' },
      { privacy: 'SELF_ONLY', allowDuet: true },
      { title: 'Vídeo', privacy: 'PRIVATE', madeForKids: false, tags: ['saúde'] },
    ]) {
      expect(TargetInput.safeParse(target({ options })).success).toBe(true);
    }
  });

  it('[AGE-NF7] cada rede resolve as próprias opções e recusa as de outra', () => {
    expect(POST_OPTIONS_SCHEMAS.INSTAGRAM.safeParse({ link: 'https://a.com' }).success).toBe(false);
    expect(POST_OPTIONS_SCHEMAS.FACEBOOK.safeParse({ title: 'x' }).success).toBe(false);
    expect(POST_OPTIONS_SCHEMAS.TIKTOK.parse({ privacy: 'SELF_ONLY' })).toEqual({
      privacy: 'SELF_ONLY',
      allowComments: true,
      allowDuet: false,
      allowStitch: false,
      brandContent: false,
      brandOrganic: false,
    });
  });

  it('[AGE-NF7] limites de lista: 1 a 25 destinos, até 10 mídias', () => {
    expect(CreatePostBody.safeParse({ targets: [] }).success).toBe(false);
    expect(CreatePostBody.safeParse({ targets: Array(26).fill(target()) }).success).toBe(false);
    // Conta repetida passa pelo schema: o service responde DUPLICATE_TARGET (AGE-01.2).
    expect(CreatePostBody.safeParse({ targets: [target(), target()] }).success).toBe(true);
    expect(CreatePostBody.safeParse({ targets: [target(), target({ accountId: ACCOUNT_2 })] }).success).toBe(
      true,
    );
    expect(
      CreatePostBody.safeParse({ targets: [target()], mediaAssetIds: Array(11).fill(ASSET) }).success,
    ).toBe(false);
  });

  it('[AGE-NF7] legenda com byte nulo é recusada', () => {
    expect(CreatePostBody.safeParse({ caption: 'a\u0000b', targets: [target()] }).success).toBe(false);
  });

  it('[AGE-NF7] valores padrão do corpo de criação', () => {
    const parsed = CreatePostBody.parse({ targets: [target()] });
    expect(parsed).toEqual({
      caption: '',
      firstComment: null,
      plannedAt: null,
      mediaAssetIds: [],
      targets: [
        {
          accountId: ACCOUNT,
          format: 'PHOTO',
          captionOverride: null,
          firstCommentOverride: null,
          options: {},
        },
      ],
    });
  });
});

describe('[AGE-03.1] ScheduleInput', () => {
  it('[AGE-03.1] aceita `at` com fuso e `now: true`', () => {
    expect(ScheduleInput.safeParse({ at: '2026-12-10T09:30:00-03:00' }).success).toBe(true);
    expect(ScheduleInput.safeParse({ at: '2026-12-10T12:30:00Z' }).success).toBe(true);
    expect(ScheduleInput.safeParse({ now: true }).success).toBe(true);
  });

  it('[AGE-03.1] recusa `now: false`, os dois juntos, nenhum e data sem formato ISO', () => {
    expect(ScheduleInput.safeParse({ now: false }).success).toBe(false);
    expect(ScheduleInput.safeParse({ at: '2026-12-10T12:30:00Z', now: true }).success).toBe(false);
    expect(ScheduleInput.safeParse({ at: '10/12/2026 09:30' }).success).toBe(false);
    const empty = ScheduleInput.safeParse({});
    expect(empty.success).toBe(false);
    expect(empty.error?.issues.map((i) => i.path.join('.'))).toEqual(['at']);
  });

  it('[AGE-09.4] ResolveOverdueBody: reagendar exige `at`', () => {
    expect(ResolveOverdueBody.safeParse({ action: 'PUBLISH_NOW' }).success).toBe(true);
    expect(ResolveOverdueBody.safeParse({ action: 'RESCHEDULE' }).success).toBe(false);
    expect(ResolveOverdueBody.safeParse({ action: 'RESCHEDULE', at: '2026-12-10T12:30:00Z' }).success).toBe(
      true,
    );
    expect(ResolveOverdueBody.safeParse({ action: 'CANCEL', at: '2026-12-10T12:30:00Z' }).success).toBe(
      false,
    );
  });
});

describe('[AGE-11.1] ListPostsQuery', () => {
  it('[AGE-11.1] status como lista separada por vírgula ou repetida, só da whitelist', () => {
    expect(ListPostsQuery.parse({ status: 'SCHEDULED,FAILED' }).status).toEqual(['SCHEDULED', 'FAILED']);
    expect(ListPostsQuery.parse({ status: ['DRAFT'] }).status).toEqual(['DRAFT']);
    expect(ListPostsQuery.safeParse({ status: 'SCHEDULED;DROP' }).success).toBe(false);
  });

  it('[AGE-11.1] intervalo de até 93 dias, com a data inicial antes da final', () => {
    expect(ListPostsQuery.safeParse({ from: '2026-01-01', to: '2026-04-03' }).success).toBe(true);
    expect(ListPostsQuery.safeParse({ from: '2026-01-01', to: '2026-04-04' }).success).toBe(false);
    expect(ListPostsQuery.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success).toBe(false);
  });

  it('[AGE-11.1] paginação padrão de 50, no máximo 100', () => {
    expect(ListPostsQuery.parse({})).toMatchObject({ page: 1, pageSize: 50 });
    expect(ListPostsQuery.safeParse({ pageSize: '101' }).success).toBe(false);
  });
});
