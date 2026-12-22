/**
 * Dados de demonstração: `pnpm db:seed:demo` (`-- --reset` apaga e recria; `-- --delete` só apaga).
 * Cria a sub-conta "Demonstração — Clínica Exemplo" na agência do seed, com contas, posts e
 * métricas fictícios, para mostrar o calendário e as Estatísticas sem app de rede configurado.
 *
 * Nada aqui pode fazer o sistema chamar uma rede ou publicar, nem em produção:
 * - contas `NEEDS_REAUTH`, sem grant e sem token: o health check diário, as varreduras de token e
 *   a coleta de métricas só olham contas `ACTIVE`; a retenção do dispatcher segura qualquer destino
 *   que alguém agende para elas (`ON_HOLD`), e a reconexão exigiria o mesmo id externo (fictício);
 * - destinos só `PUBLISHED` (no passado), `FAILED`, `CANCELED` e `DRAFT`: nenhum estado que o
 *   dispatcher reserve, prepare ou verifique; comentários só `PUBLISHED`;
 * - `post_metrics.done = true` e `metric_syncs.next_run_at` no ano 2999: a varredura não coleta;
 * - links em `exemplo.invalid` (domínio reservado, nunca resolve) e nenhuma mídia no storage.
 *
 * Idempotente: se a sub-conta de demonstração existe, não faz nada. Roda como `crm_app`, com o RLS
 * valendo, numa transação só (com erro no meio, nada fica gravado). Pré-requisito: `pnpm db:seed`.
 */
import { randomUUID } from 'node:crypto';
import {
  addDays,
  DEFAULT_TIMEZONE,
  fromZonedParts,
  localDate,
  normalizeSearch,
  POST_FAILURE_MESSAGES,
} from '@crmsociais/shared';
import { SEED_AGENCY_ID } from './seed';
import { runInTenant } from '../src/common/tenant/tenant-context';
import type {
  MetricStage,
  PostFailureReason,
  PostFormat,
  PostTargetStatus,
  Prisma,
  SocialPlatform,
} from '../src/generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../src/prisma/app-prisma.service';

/** Id fixo: é como a segunda execução reencontra a sub-conta (em qualquer status). */
export const DEMO_LOCATION_ID = '5eed0000-0000-4000-8000-00000000de00';
export const DEMO_LOCATION_NAME = 'Demonstração — Clínica Exemplo';
/** Domínio reservado (RFC 2606): os links de demonstração nunca abrem nada real. */
export const DEMO_LINK_HOST = 'https://exemplo.invalid';
/** Bem depois de qualquer uso: a coleta diária das contas de demonstração nunca vence. */
export const DEMO_NEVER = new Date('2999-01-01T00:00:00.000Z');

const TZ = DEFAULT_TIMEZONE;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const PAST_DAYS = 60;
const FUTURE_DAYS = 30;

export class DemoSeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoSeedError';
  }
}

interface DemoAccount {
  key: string;
  platform: SocialPlatform;
  name: string;
  username: string;
  /** Alcance típico de um post, seguidores no início e ganho diário máximo. */
  reach: number;
  followers: number;
  growth: number;
  dailyReach: number;
}

const ACCOUNTS: DemoAccount[] = [
  {
    key: 'ig-clinica',
    platform: 'INSTAGRAM',
    name: 'Clínica Exemplo (demonstração)',
    username: 'clinicaexemplo.demo',
    reach: 900,
    followers: 4200,
    growth: 12,
    dailyReach: 1500,
  },
  {
    key: 'ig-dermato',
    platform: 'INSTAGRAM',
    name: 'Dermatologia Exemplo (demonstração)',
    username: 'dermatoexemplo.demo',
    reach: 500,
    followers: 1800,
    growth: 6,
    dailyReach: 700,
  },
  {
    key: 'fb-clinica',
    platform: 'FACEBOOK',
    name: 'Clínica Exemplo (demonstração)',
    username: 'clinicaexemplo.demo',
    reach: 450,
    followers: 8600,
    growth: 5,
    dailyReach: 900,
  },
  {
    key: 'fb-dermato',
    platform: 'FACEBOOK',
    name: 'Dermatologia Exemplo (demonstração)',
    username: 'dermatoexemplo.demo',
    reach: 200,
    followers: 1200,
    growth: 3,
    dailyReach: 350,
  },
];

/** Combinações de contas de um post (índices em ACCOUNTS) e peso de cada uma. */
const TARGET_SETS: Array<{ weight: number; accounts: number[] }> = [
  { weight: 50, accounts: [0, 2] },
  { weight: 20, accounts: [0] },
  { weight: 15, accounts: [1] },
  { weight: 15, accounts: [1, 3] },
];

const SLOTS: Array<[number, number]> = [
  [9, 0],
  [12, 30],
  [18, 0],
  [19, 30],
  [20, 0],
];

const CAPTIONS = [
  'Protetor solar todos os dias, inclusive nos dias nublados. Reaplique a cada 2 horas quando estiver ao ar livre.',
  'Check-up anual: o melhor momento para cuidar da saúde é antes de aparecer qualquer sintoma. Agende o seu.',
  'Hidratação é a base de tudo: beba água ao longo do dia e repare na diferença na pele e na disposição.',
  'Bastidores da clínica: conheça a nossa sala de atendimento, pensada para o seu conforto.',
  'Você sabia? Dormir bem ajuda na recuperação da pele e no equilíbrio do humor. Quantas horas você dorme?',
  'Mitos e verdades sobre acne: comer chocolate causa espinha? Arraste para o lado e descubra.',
  'Rotina simples de cuidados: limpeza, hidratação e proteção. Três passos que fazem diferença.',
  'Atendimento com hora marcada e sem pressa. Escute, pergunte, tire suas dúvidas.',
  'Dica de hoje: troque a fronha do travesseiro toda semana. Parece pouco, mas ajuda a pele.',
  'Pergunta da semana: qual cuidado você mais esquece no dia a dia? Conta pra gente nos comentários.',
  'Exercício físico regular melhora a circulação e a saúde como um todo. Comece com 20 minutos.',
  'Alimentação colorida: frutas e verduras variadas trazem vitaminas que o corpo agradece.',
  'Novo horário de atendimento aos sábados pela manhã. Consulte a disponibilidade pela recepção.',
  'Depoimento fictício para demonstração: "Fui muito bem atendida do começo ao fim."',
  'Verão chegando: chapéu, óculos escuros e protetor solar são os melhores acessórios da estação.',
  'Unhas também falam sobre a saúde. Manchas ou alterações persistentes merecem avaliação.',
  'Cuidado com receitas caseiras na pele: o que funciona para alguém pode irritar outra pessoa.',
  'Equipe em capacitação: estudar sempre é parte do nosso compromisso com você.',
  'Lembrete: leve seus exames anteriores na consulta. Eles ajudam a contar a sua história.',
  'Estresse aparece na pele. Pausas curtas ao longo do dia ajudam a recarregar.',
  'Vídeo rápido: como aplicar o protetor solar na quantidade certa.',
  'Perguntas frequentes da recepção, respondidas em um só post. Salve para consultar depois.',
  'Semana de conscientização: informação de qualidade é o primeiro passo do cuidado.',
  'Agradecemos a cada paciente que confia no nosso trabalho. Obrigado por estar aqui.',
];

const FIRST_COMMENT = '#saude #bemestar #clinicaexemplo #demonstracao';

const FAILURES: Array<{ reason: PostFailureReason; message: string }> = [
  { reason: 'MEDIA_REJECTED', message: POST_FAILURE_MESSAGES.MEDIA_REJECTED },
  { reason: 'CONTENT_REJECTED', message: POST_FAILURE_MESSAGES.CAPTION_REJECTED },
  { reason: 'PLATFORM_UNAVAILABLE', message: POST_FAILURE_MESSAGES.PLATFORM_UNAVAILABLE },
];

/** Marcos da escada (spec 04); a foto da importação (`IMPORT`, spec 15) não entra na demonstração. */
type LadderStage = Exclude<MetricStage, 'IMPORT'>;

const STAGE_OFFSET_MS: Record<LadderStage, number> = { T1H: HOUR_MS, T24H: DAY_MS, T7D: 7 * DAY_MS };
/** Parte do valor final (7 dias) já vista em cada marco. */
const STAGE_SHARE: Record<LadderStage, number> = { T1H: 0.3, T24H: 0.85, T7D: 1 };

/** Gerador determinístico (mulberry32): o mesmo formato de dados a cada execução. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    between: (min: number, max: number) => min + (max - min) * next(),
    int: (min: number, max: number) => Math.floor(min + (max - min + 1) * next()),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    weighted: <T extends { weight: number }>(items: readonly T[]): T => {
      let r = next() * items.reduce((sum, item) => sum + item.weight, 0);
      for (const item of items) {
        r -= item.weight;
        if (r < 0) return item;
      }
      return items[items.length - 1]!;
    },
  };
}

const at = (date: string, [hour, minute]: [number, number]) => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return fromZonedParts({ year, month, day, hour, minute }, TZ);
};
const dbDate = (date: string) => new Date(`${date}T00:00:00.000Z`);

function formatOf(platform: SocialPlatform, r: number): PostFormat {
  if (platform === 'INSTAGRAM') return r < 0.5 ? 'PHOTO' : r < 0.75 ? 'CAROUSEL' : 'REEL';
  return r < 0.4 ? 'PHOTO' : r < 0.7 ? 'TEXT' : 'VIDEO';
}

const FORMAT_REACH: Record<PostFormat, number> = {
  PHOTO: 1,
  CAROUSEL: 1.2,
  REEL: 1.8,
  TEXT: 0.6,
  LINK: 0.7,
  VIDEO: 1.3,
};

type Outcome = 'DRAFT' | 'PUBLISHED' | 'PARTIAL' | 'FAILED' | 'CANCELED';

export interface DemoSummary {
  created: boolean;
  posts: number;
  targets: number;
  accounts: number;
}

/** Tudo o que a sub-conta tem, na ordem das FKs. Roda no contexto da sub-conta (RLS). */
async function deleteLocationData(tx: TenantTx, locationId: string): Promise<boolean> {
  const found = await tx.location.findFirst({ where: { id: locationId }, select: { id: true } });
  if (!found) return false;
  const where = { locationId };
  await tx.postMetricSnapshot.deleteMany({ where });
  await tx.postMetric.deleteMany({ where });
  await tx.postComment.deleteMany({ where });
  await tx.postMedia.deleteMany({ where });
  await tx.postTarget.deleteMany({ where });
  await tx.post.deleteMany({ where });
  await tx.accountMetricsDaily.deleteMany({ where });
  await tx.metricSync.deleteMany({ where });
  await tx.socialAccountNotice.deleteMany({ where });
  await tx.socialAccountClaim.deleteMany({ where });
  await tx.socialAccount.deleteMany({ where });
  await tx.socialGrant.deleteMany({ where });
  await tx.socialConnectInvite.deleteMany({ where });
  await tx.asset.deleteMany({ where });
  await tx.locationUser.deleteMany({ where });
  await tx.location.delete({ where: { id: locationId } });
  return true;
}

async function createDemo(tx: TenantTx, now: Date): Promise<DemoSummary> {
  const owner = await tx.user.findFirst({
    where: { agencyId: SEED_AGENCY_ID, agencyRole: 'OWNER', active: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (!owner) throw new DemoSeedError('Agência ou OWNER do seed não encontrados: rode `pnpm db:seed` antes.');

  const clash = await tx.location.findFirst({
    where: {
      agencyId: SEED_AGENCY_ID,
      status: 'ACTIVE',
      name: { equals: DEMO_LOCATION_NAME, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (clash) throw new DemoSeedError('Já existe outra sub-conta ativa com o nome da demonstração.');

  await tx.location.create({
    data: { id: DEMO_LOCATION_ID, agencyId: SEED_AGENCY_ID, name: DEMO_LOCATION_NAME, timezone: TZ },
  });

  const rand = prng(20261214);
  const locationId = DEMO_LOCATION_ID;
  const connectedAt = new Date(now.getTime() - (PAST_DAYS + 30) * DAY_MS);

  // Contas: NEEDS_REAUTH e sem grant nem token (veja o cabeçalho). O claim mantém a regra de uma
  // conta externa por agência; os ids externos são fictícios.
  const accounts = ACCOUNTS.map((account) => ({ ...account, id: randomUUID() }));
  await tx.socialAccount.createMany({
    data: accounts.map((account) => ({
      id: account.id,
      locationId,
      grantId: null,
      platform: account.platform,
      authProvider:
        account.platform === 'INSTAGRAM' ? ('META_INSTAGRAM' as const) : ('META_FACEBOOK' as const),
      type: account.platform === 'INSTAGRAM' ? ('INSTAGRAM_BUSINESS' as const) : ('FACEBOOK_PAGE' as const),
      externalId: `demo-${account.key}`,
      name: account.name,
      username: account.username,
      accessTokenEnc: null,
      status: 'NEEDS_REAUTH' as const,
      statusReason: 'TOKEN_EXPIRED' as const,
      statusChangedAt: now,
      connectedAt,
      connectedByUserId: owner.id,
    })),
  });
  await tx.socialAccountClaim.createMany({
    data: accounts.map((account) => ({
      agencyId: SEED_AGENCY_ID,
      platform: account.platform,
      externalId: `demo-${account.key}`,
      locationId,
      accountId: account.id,
    })),
  });

  const posts: Prisma.PostCreateManyInput[] = [];
  const targets: Prisma.PostTargetCreateManyInput[] = [];
  const metrics: Prisma.PostMetricCreateManyInput[] = [];
  const snapshots: Prisma.PostMetricSnapshotCreateManyInput[] = [];
  const comments: Prisma.PostCommentCreateManyInput[] = [];

  const today = localDate(now, TZ);
  for (let offset = -PAST_DAYS; offset <= FUTURE_DAYS; offset++) {
    const date = addDays(today, offset);
    const r = rand.next();
    const count = offset < 0 ? (r < 0.12 ? 2 : r < 0.85 ? 1 : 0) : r < 0.6 ? 1 : 0;
    const slots = [...SLOTS].sort(() => rand.next() - 0.5).slice(0, count);
    for (const slot of slots) {
      const plannedAt = at(date, slot);
      const o = rand.next();
      // Do futuro, só rascunhos: nada que o dispatcher pegue.
      const outcome: Outcome =
        offset >= 0
          ? 'DRAFT'
          : o < 0.04
            ? 'DRAFT'
            : o < 0.1
              ? 'CANCELED'
              : o < 0.15
                ? 'FAILED'
                : o < 0.23
                  ? 'PARTIAL'
                  : 'PUBLISHED';
      const caption = rand.pick(CAPTIONS);
      const set = rand.weighted(TARGET_SETS).accounts.map((i) => accounts[i]!);
      const firstComment = set[0]!.platform === 'INSTAGRAM' && rand.next() < 0.3 ? FIRST_COMMENT : null;
      const createdAt = new Date(Math.min(now.getTime(), plannedAt.getTime()) - rand.int(2, 10) * DAY_MS);
      const postId = randomUUID();
      posts.push({
        id: postId,
        locationId,
        caption,
        firstComment,
        plannedAt,
        searchText: normalizeSearch(caption),
        createdBy: owner.id,
        createdAt,
        updatedAt: createdAt,
      });

      set.forEach((account, index) => {
        let status: PostTargetStatus;
        if (outcome === 'DRAFT') status = 'DRAFT';
        else if (outcome === 'CANCELED') status = 'CANCELED';
        else if (outcome === 'FAILED') status = 'FAILED';
        else if (outcome === 'PARTIAL') status = index === set.length - 1 ? 'FAILED' : 'PUBLISHED';
        else status = 'PUBLISHED';

        const targetId = randomUUID();
        const format = formatOf(account.platform, rand.next());
        const runAt = status === 'DRAFT' ? null : plannedAt;
        const base = {
          id: targetId,
          postId,
          locationId,
          accountId: account.id,
          platform: account.platform,
          format,
        };

        if (status === 'DRAFT') {
          targets.push({ ...base, status, statusChangedAt: createdAt, createdAt, updatedAt: createdAt });
          return;
        }
        if (status === 'CANCELED') {
          const canceledAt = new Date(plannedAt.getTime() - rand.int(1, 48) * HOUR_MS);
          targets.push({
            ...base,
            status,
            runAt,
            statusChangedAt: canceledAt,
            createdAt,
            updatedAt: canceledAt,
          });
          return;
        }
        const startedAt = new Date(plannedAt.getTime() + rand.int(1, 8) * 1000);
        if (status === 'FAILED') {
          const failure = rand.pick(FAILURES);
          const attempt = failure.reason === 'PLATFORM_UNAVAILABLE' ? 6 : 1;
          const failedAt = new Date(startedAt.getTime() + (attempt > 1 ? 2 * HOUR_MS : 20_000));
          targets.push({
            ...base,
            status,
            runAt,
            attempt,
            autoRetries: attempt - 1,
            queuedAt: plannedAt,
            startedAt,
            preparedVersion: 1,
            failureReason: failure.reason,
            failureMessage: failure.message,
            statusChangedAt: failedAt,
            createdAt,
            updatedAt: failedAt,
          });
          return;
        }

        // PUBLISHED, sempre no passado: ids e links fictícios.
        const publishedAt = new Date(startedAt.getTime() + rand.int(5, 40) * 1000);
        const externalId = `demo-${targetId.slice(0, 8)}`;
        targets.push({
          ...base,
          status,
          runAt,
          attempt: 1,
          queuedAt: plannedAt,
          startedAt,
          sendStartedAt: startedAt,
          publishedAt,
          preparedVersion: 1,
          externalId,
          permalink: `${DEMO_LINK_HOST}/${account.platform.toLowerCase()}/${externalId}`,
          statusChangedAt: publishedAt,
          createdAt,
          updatedAt: publishedAt,
        });

        // Métricas: valor final (7 dias) e a parte vista em cada marco já passado.
        const age = now.getTime() - publishedAt.getTime();
        const stages = (['T1H', 'T24H', 'T7D'] as const).filter((s) => age >= STAGE_OFFSET_MS[s]);
        const trend = 1 + 0.004 * (PAST_DAYS + offset);
        const reach = account.reach * FORMAT_REACH[format] * rand.between(0.6, 1.6) * trend;
        const ig = account.platform === 'INSTAGRAM';
        const final = {
          reach,
          views: reach * (format === 'REEL' ? rand.between(2.5, 4) : rand.between(1.2, 1.6)),
          likes: reach * (ig ? rand.between(0.04, 0.09) : rand.between(0.02, 0.05)),
          comments: reach * rand.between(0.003, 0.012),
          shares: reach * rand.between(0.004, 0.02),
          saves: ig ? reach * rand.between(0.01, 0.035) : null,
        };
        const valuesAt = (stage: LadderStage) => {
          const share = STAGE_SHARE[stage];
          const v = (x: number) => Math.round(x * share);
          return {
            reach: v(final.reach),
            views: v(final.views),
            likes: v(final.likes),
            comments: v(final.comments),
            shares: v(final.shares),
            saves: final.saves === null ? null : v(final.saves),
          };
        };
        const collectedAt = (stage: LadderStage) =>
          new Date(
            Math.min(now.getTime(), publishedAt.getTime() + STAGE_OFFSET_MS[stage] + rand.int(1, 9) * 60_000),
          );
        for (const stage of stages) {
          snapshots.push({
            targetId,
            locationId,
            stage,
            collectedAt: collectedAt(stage),
            ...valuesAt(stage),
          });
        }
        const last = stages[stages.length - 1];
        // `done = true` sempre: a varredura nunca escolhe estes destinos (sem marco, sem coleta).
        metrics.push({
          targetId,
          locationId,
          stage: last ?? null,
          ...(last ? { ...valuesAt(last), collectedAt: collectedAt(last) } : {}),
          done: true,
        });
        if (firstComment && account.platform === 'INSTAGRAM') {
          const commentId = `demo-c-${targetId.slice(0, 8)}`;
          comments.push({
            targetId,
            locationId,
            platform: account.platform,
            status: 'PUBLISHED',
            attempt: 1,
            sendStartedAt: new Date(publishedAt.getTime() + 5_000),
            externalId: commentId,
            permalink: `${DEMO_LINK_HOST}/instagram/${externalId}/c/${commentId}`,
          });
        }
      });
    }
  }

  await tx.post.createMany({ data: posts });
  // O gatilho de post_targets deriva status e scheduled_at de cada post.
  await tx.postTarget.createMany({ data: targets });
  await tx.postMetric.createMany({ data: metrics });
  await tx.postMetricSnapshot.createMany({ data: snapshots });
  await tx.postComment.createMany({ data: comments });

  // Métricas diárias das contas: seguidores do dia local; alcance e visualizações até ontem.
  const daily: Prisma.AccountMetricsDailyCreateManyInput[] = [];
  for (const account of accounts) {
    let followers = account.followers;
    for (let offset = -PAST_DAYS; offset <= 0; offset++) {
      const date = addDays(today, offset);
      followers += rand.int(0, account.growth);
      const reach = offset < 0 ? Math.round(account.dailyReach * rand.between(0.7, 1.3)) : null;
      daily.push({
        accountId: account.id,
        locationId,
        date: dbDate(date),
        followers,
        reach,
        views: reach === null ? null : Math.round(reach * rand.between(1.5, 2.5)),
        collectedAt: offset < 0 ? at(addDays(date, 1), [5, 30]) : now,
      });
    }
  }
  await tx.accountMetricsDaily.createMany({ data: daily });
  await tx.metricSync.createMany({
    data: accounts.map((account) => ({
      accountId: account.id,
      locationId,
      lastSuccessAt: new Date(now.getTime() - 45 * 60_000),
      nextRunAt: DEMO_NEVER,
    })),
  });

  return { created: true, posts: posts.length, targets: targets.length, accounts: accounts.length };
}

const demoContext = { agencyId: SEED_AGENCY_ID, locationId: DEMO_LOCATION_ID };

/** Cria a sub-conta de demonstração se ela não existe. Com `reset`, apaga e recria. */
export async function seedDemo(
  databaseUrl: string,
  opts: { reset?: boolean; now?: Date } = {},
): Promise<DemoSummary> {
  const prisma = new AppPrismaService({ DATABASE_URL: databaseUrl });
  try {
    return await runInTenant(demoContext, () =>
      prisma.tenantTransaction(async (tx) => {
        if (opts.reset) await deleteLocationData(tx, DEMO_LOCATION_ID);
        else if (await tx.location.findFirst({ where: { id: DEMO_LOCATION_ID }, select: { id: true } })) {
          return { created: false, posts: 0, targets: 0, accounts: 0 };
        }
        return createDemo(tx, opts.now ?? new Date());
      }),
    );
  } finally {
    await prisma.onModuleDestroy();
  }
}

/** Apaga a sub-conta de demonstração e tudo o que ela tem (inclusive o que foi criado pela tela). */
export async function deleteDemo(databaseUrl: string): Promise<boolean> {
  const prisma = new AppPrismaService({ DATABASE_URL: databaseUrl });
  try {
    return await runInTenant(demoContext, () =>
      prisma.tenantTransaction((tx) => deleteLocationData(tx, DEMO_LOCATION_ID)),
    );
  } finally {
    await prisma.onModuleDestroy();
  }
}

async function main() {
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) throw new DemoSeedError('Defina DATABASE_URL (apps/server/.env).');
  const args = new Set(process.argv.slice(2));
  const unknown = [...args].filter((a) => a !== '--reset' && a !== '--delete');
  if (unknown.length > 0)
    throw new DemoSeedError('Opções aceitas: --reset (apaga e recria) ou --delete (só apaga).');

  if (args.has('--delete')) {
    const deleted = await deleteDemo(databaseUrl);
    process.stdout.write(
      deleted ? 'Sub-conta de demonstração apagada.\n' : 'Não há sub-conta de demonstração para apagar.\n',
    );
    return;
  }
  const result = await seedDemo(databaseUrl, { reset: args.has('--reset') });
  process.stdout.write(
    result.created
      ? `Demonstração criada: "${DEMO_LOCATION_NAME}" com ${result.accounts} contas, ${result.posts} posts e ${result.targets} destinos.\n`
      : 'A sub-conta de demonstração já existe; nada mudou. Use --reset para recriar com datas de hoje.\n',
  );
}

if (typeof require !== 'undefined' && require.main === module) {
  main().catch((error: unknown) => {
    // Erro inesperado: só o nome, porque a mensagem do Prisma pode trazer os dados da operação.
    const message =
      error instanceof DemoSeedError
        ? error.message
        : `Seed de demonstração falhou (${error instanceof Error ? error.name : 'erro desconhecido'}). Confira o banco, as migrations e o \`pnpm db:seed\`.`;
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
