/**
 * Dados do E2E (spec 03, tarefa 18), gravados no Postgres de dev como `crm_app`, com o RLS valendo.
 * Roda pelo `tsx` do apps/server (chamado pelo global-setup do Playwright):
 *   tsx ../../e2e/fixtures/db-setup.ts <arquivo-de-saída.json>
 *   tsx ../../e2e/fixtures/db-setup.ts --clean   (global-teardown: apaga os posts do E2E)
 *
 * Agência própria ("Agência E2E"), isolada da agência do seed: dez sub-contas, dez MANAGER, um
 * EDITOR e um VIEWER (um login por arquivo de teste, para não esbarrar no limite de login nem na
 * rotação do refresh), um
 * OWNER com 2 etapas (segredo TOTP fixo do E2E, cifrado com a `TOKEN_ENCRYPTION_KEY` de dev), contas
 * falsas ACTIVE (as quatro redes na principal, só o Facebook nas outras; sem grant nem token: o
 * publisher é o falso, com `NODE_ENV=test`; o Instagram das sub-contas do histórico e da colaboração
 * tem um grant com token falso, que a importação da spec 15 e a publicação da spec 16 leem).
 * A cada execução apaga os posts, as filas, as categorias e tags, as metas e os ajustes de alerta, as importações, os links de aprovação e o envio mensal das
 * sub-contas E2E, as notificações, as preferências de e-mail e as conexões do Claude da Agência E2E, volta o modo de aprovação a `NONE` (os outros E2E assumem sem aprovação) e recria
 * os posts de base.
 * Nunca escreve senha nem e-mail na saída.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fromZonedParts, labelKey, localDate, normalizeSearch } from '@crmsociais/shared';
import { hashPassword } from '../../apps/server/src/common/security/password-hasher';
import { SecretCipher } from '../../apps/server/src/common/security/secret-cipher';
import { runInTenant } from '../../apps/server/src/common/tenant/tenant-context';
import type { SocialPlatform } from '../../apps/server/src/generated/prisma/client';
import { AppPrismaService } from '../../apps/server/src/prisma/app-prisma.service';
import { E2E } from './constants';

const TZ = 'America/Sao_Paulo';
const ACCOUNTS: { platform: SocialPlatform; type: string; authProvider: string; name: string }[] = [
  { platform: 'FACEBOOK', type: 'FACEBOOK_PAGE', authProvider: 'META_FACEBOOK', name: 'Página E2E' },
  { platform: 'INSTAGRAM', type: 'INSTAGRAM_BUSINESS', authProvider: 'META_FACEBOOK', name: 'Instagram E2E' },
  { platform: 'TIKTOK', type: 'TIKTOK_PROFILE', authProvider: 'TIKTOK', name: 'TikTok E2E' },
  { platform: 'YOUTUBE', type: 'YOUTUBE_CHANNEL', authProvider: 'GOOGLE', name: 'YouTube E2E' },
];

const LOCATIONS = [
  E2E.locationId,
  E2E.volumeLocationId,
  E2E.loopLocationId,
  E2E.approvalLocationId,
  E2E.queuesLocationId,
  E2E.labelsLocationId,
  E2E.goalsLocationId,
  E2E.mcpLocationId,
  E2E.historyLocationId,
  E2E.collabLocationId,
] as const;

/** Instagram com grant (token falso cifrado): o histórico (spec 15) e a colaboração (spec 16). */
const GRANT_ACCOUNTS: Readonly<Record<string, { user: string; name: string; username: string | null }>> = {
  [E2E.historyLocationId]: { user: 'historico', name: 'Instagram Histórico E2E', username: null },
  [E2E.collabLocationId]: { user: 'colab', name: 'Instagram Collab E2E', username: 'clinica.e2e' },
};

/**
 * Apaga os posts da sub-conta (o post-modelo leva a série junto; o histórico de aprovação vai em
 * cascata), depois as importações e os links de aprovação, que os posts e o histórico referenciam
 * com `ON DELETE RESTRICT`, e o envio mensal do relatório (um scheduler de dev não manda e-mail do
 * E2E; o teste da spec 07 começa do envio desligado). Depois dos posts (os modelos levam os itens
 * em cascata), os itens que sobrarem e as filas (spec 11), sem a cascata da fila sobre os itens, e
 * as categorias e tags (spec 12; os links das tags já foram com os posts), e as metas e os ajustes
 * de alerta (spec 13). Volta o modo de aprovação a `NONE`.
 */
async function clearPosts(prisma: AppPrismaService, locationId: string) {
  await prisma.tenantTransaction(async (tx) => {
    await tx.post.deleteMany({ where: { locationId } });
    await tx.contentQueueItem.deleteMany({ where: { locationId } });
    await tx.contentQueue.deleteMany({ where: { locationId } });
    await tx.postTag.deleteMany({ where: { locationId } });
    await tx.postCategory.deleteMany({ where: { locationId } });
    await tx.postImport.deleteMany({ where: { locationId } });
    await tx.approvalLink.deleteMany({ where: { locationId } });
    await tx.reportSettings.deleteMany({ where: { locationId } });
    await tx.locationGoal.deleteMany({ where: { locationId } });
    await tx.locationAlertSettings.deleteMany({ where: { locationId } });
    await tx.location.update({ where: { id: locationId }, data: { approvalMode: 'NONE' } });
    if (locationId === E2E.historyLocationId) {
      // Spec 15: importações, capas importadas, série diária e a marca do mais recente visto
      // (`native_seen_at`) começam do zero, para os contadores do teste valerem a cada execução.
      await tx.historyImport.deleteMany({ where: { locationId } });
      await tx.asset.deleteMany({ where: { locationId, imported: true } });
      await tx.accountMetricsDaily.deleteMany({ where: { locationId } });
      await tx.metricSync.deleteMany({ where: { locationId } });
    }
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Posts nativos que o worker do E2E põe no Instagram falso (spec 15): quatro dentro dos 12 meses,
 * um com o mesmo id da rede do post já publicado pelo CRM (ignorado, HIS-02.2) e um de 400 dias,
 * fora do período. As datas ficam em `publishedAt` (ISO), relativas a agora.
 */
const HISTORY_SYSTEM_EXTERNAL_ID = 'e2e-historico-publicado-pelo-crm';
function historyNatives(now: number) {
  const native = (key: string, days: number, caption: string, format: string) => ({
    externalId: `e2e-historico-${key}`,
    publishedAt: new Date(now - days * DAY_MS - 2 * 60 * 60 * 1000).toISOString(),
    caption,
    format,
    permalink: `https://www.instagram.com/p/e2e-historico-${key}/`,
    coverUrl: null,
    metrics: null,
  });
  return [
    native('reel', 3, 'E2E nativo reel da clínica', 'REEL'),
    native('foto', 10, 'E2E nativo foto da equipe', 'PHOTO'),
    native('carrossel', 20, 'E2E nativo carrossel de dicas', 'CAROUSEL'),
    native('antigo', 200, 'E2E nativo antigo do ano', 'PHOTO'),
    {
      ...native('crm', 5, 'Legenda da rede que não deve entrar', 'PHOTO'),
      externalId: HISTORY_SYSTEM_EXTERNAL_ID,
    },
    native('fora', 400, 'E2E nativo fora do período', 'PHOTO'),
  ];
}

/** Primeiro dia (`AAAA-MM-01`) do mês `offset` meses depois do atual, no fuso da sub-conta. */
function monthStart(offset: number): string {
  const [year, month] = localDate(Date.now(), TZ).split('-').map(Number) as [number, number];
  const index = year * 12 + (month - 1) + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
}

const at = (month: string, day: number, hour: number, minute = 0) => {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return fromZonedParts({ year, month: m, day, hour, minute }, TZ);
};

async function main() {
  const out = process.argv[2];
  const databaseUrl = process.env['DATABASE_URL'];
  if (!out || !databaseUrl) throw new Error('Uso: db-setup.ts <saída.json> (com DATABASE_URL no ambiente).');
  if (process.env['NODE_ENV'] === 'production') throw new Error('O E2E não roda em produção.');

  const prisma = new AppPrismaService({ DATABASE_URL: databaseUrl });
  if (out === '--clean') {
    // Sem posts agendados do E2E no banco de dev: um scheduler de dev não tenta publicá-los.
    try {
      for (const locationId of LOCATIONS) {
        await runInTenant({ agencyId: E2E.agencyId, locationId }, () => clearPosts(prisma, locationId));
      }
      process.stdout.write('Posts do E2E apagados.\n');
    } finally {
      await prisma.onModuleDestroy();
    }
    return;
  }
  const encryptionKey = process.env['TOKEN_ENCRYPTION_KEY'];
  if (!encryptionKey) throw new Error('TOKEN_ENCRYPTION_KEY ausente no ambiente do E2E.');
  const passwordHash = await hashPassword(E2E.password);
  // Mês A: criar e arrastar; mês B: adiar em massa. Ambos no futuro inteiro.
  const monthA = monthStart(1);
  const monthB = monthStart(2);

  try {
    const data = await runInTenant({ agencyId: E2E.agencyId }, () =>
      prisma.tenantTransaction(async (tx) => {
        await tx.agency.upsert({
          where: { id: E2E.agencyId },
          create: { id: E2E.agencyId, name: 'Agência E2E' },
          update: {},
        });
        for (const [id, name] of [
          [E2E.locationId, 'E2E Calendário'],
          [E2E.volumeLocationId, 'E2E Volume'],
          [E2E.loopLocationId, 'E2E Loop'],
          [E2E.approvalLocationId, 'E2E Aprovação'],
          [E2E.queuesLocationId, 'E2E Filas'],
          [E2E.labelsLocationId, 'E2E Categorias'],
          [E2E.goalsLocationId, 'E2E Metas'],
          [E2E.mcpLocationId, 'E2E Claude'],
          [E2E.historyLocationId, 'E2E Histórico'],
          [E2E.collabLocationId, 'E2E Colaboração'],
        ] as const) {
          await tx.location.upsert({
            where: { id },
            create: { id, agencyId: E2E.agencyId, name, timezone: TZ },
            update: { status: 'ACTIVE', timezone: TZ },
          });
        }
        const users: Record<string, string> = {};
        for (const [key, email, locationId, role] of [
          ['manager', E2E.managerEmail, E2E.locationId, 'MANAGER'],
          ['perf', E2E.perfEmail, E2E.volumeLocationId, 'MANAGER'],
          ['loop', E2E.loopEmail, E2E.loopLocationId, 'MANAGER'],
          ['editor', E2E.editorEmail, E2E.approvalLocationId, 'EDITOR'],
          ['approver', E2E.approverEmail, E2E.approvalLocationId, 'MANAGER'],
          ['filas', E2E.queuesEmail, E2E.queuesLocationId, 'MANAGER'],
          ['categorias', E2E.labelsEmail, E2E.labelsLocationId, 'MANAGER'],
          ['metas', E2E.goalsEmail, E2E.goalsLocationId, 'MANAGER'],
          ['metas-leitura', E2E.goalsViewerEmail, E2E.goalsLocationId, 'VIEWER'],
          ['claude', E2E.mcpMemberEmail, E2E.mcpLocationId, 'MANAGER'],
          ['historico', E2E.historyEmail, E2E.historyLocationId, 'MANAGER'],
          ['colab', E2E.collabEmail, E2E.collabLocationId, 'MANAGER'],
        ] as const) {
          const found = await tx.user.findUnique({ where: { email } });
          if (found && found.agencyId !== E2E.agencyId)
            throw new Error('E-mail do E2E já usado em outra agência.');
          const user = found
            ? await tx.user.update({ where: { id: found.id }, data: { passwordHash, active: true } })
            : await tx.user.create({
                data: {
                  agencyId: E2E.agencyId,
                  name: `E2E ${key}`,
                  email,
                  agencyRole: 'MEMBER',
                  passwordHash,
                },
              });
          await tx.locationUser.upsert({
            where: { locationId_userId: { locationId, userId: user.id } },
            create: { locationId, userId: user.id, agencyId: E2E.agencyId, role },
            update: { role },
          });
          users[key] = user.id;
        }
        // OWNER (spec 07): acesso a todas as sub-contas; 2 etapas obrigatórias, com o passo usado zerado
        // a cada execução para o código do teste não ser recusado como repetido.
        const totp = {
          totpSecret: new SecretCipher({ TOKEN_ENCRYPTION_KEY: encryptionKey }).encrypt(E2E.ownerTotpSecret),
          totpEnabledAt: new Date(),
          totpLastStep: null,
        };
        const owner = await tx.user.findUnique({ where: { email: E2E.ownerEmail } });
        if (owner && owner.agencyId !== E2E.agencyId)
          throw new Error('E-mail do E2E já usado em outra agência.');
        if (owner) {
          await tx.user.update({
            where: { id: owner.id },
            data: { passwordHash, active: true, agencyRole: 'OWNER', ...totp },
          });
        } else {
          await tx.user.create({
            data: {
              agencyId: E2E.agencyId,
              name: 'E2E owner',
              email: E2E.ownerEmail,
              agencyRole: 'OWNER',
              passwordHash,
              ...totp,
            },
          });
        }
        // Spec 09: o sino e as preferências de e-mail das pessoas E2E começam vazios a cada execução.
        await tx.notification.deleteMany({ where: { agencyId: E2E.agencyId } });
        await tx.notificationPreference.deleteMany({ where: { agencyId: E2E.agencyId } });
        // Spec 14: as conexões do Claude da Agência E2E (códigos e tokens vão em cascata) começam
        // vazias; os clientes registrados pelo teste ficam para a limpeza diária dos órfãos.
        await tx.mcpAuthorization.deleteMany({ where: { agencyId: E2E.agencyId } });
        return { users };
      }),
    );

    const accountIds: Record<string, Record<string, string>> = {};
    for (const locationId of LOCATIONS) {
      await runInTenant({ agencyId: E2E.agencyId, locationId }, () => clearPosts(prisma, locationId));
      accountIds[locationId] = await runInTenant({ agencyId: E2E.agencyId, locationId }, () =>
        prisma.tenantTransaction(async (tx) => {
          const ids: Record<string, string> = {};
          const wanted =
            locationId === E2E.locationId
              ? ACCOUNTS
              : GRANT_ACCOUNTS[locationId]
                ? ACCOUNTS.filter((a) => a.platform === 'INSTAGRAM')
                : ACCOUNTS.slice(0, 1);
          for (const account of wanted) {
            const externalId = `e2e-${locationId.slice(-2)}-${account.platform.toLowerCase()}`;
            const row = await tx.socialAccount.upsert({
              where: {
                locationId_platform_externalId: { locationId, platform: account.platform, externalId },
              },
              create: {
                locationId,
                platform: account.platform,
                authProvider: account.authProvider as never,
                type: account.type as never,
                externalId,
                name: account.name,
                status: 'ACTIVE',
                statusChangedAt: new Date(),
                connectedAt: new Date(),
              },
              update: { status: 'ACTIVE', statusReason: null, name: account.name },
            });
            ids[account.platform] = row.id;
            const granted = GRANT_ACCOUNTS[locationId];
            if (granted) {
              // A importação e a publicação leem o token pelo grant (GrantTokensService): o Instagram
              // ganha um grant ACTIVE com um token falso cifrado. O adapter é o falso (NODE_ENV=test).
              // O token é cifrado de novo a cada execução: um grant que sobrou no banco de dev,
              // cifrado com outra chave, faria a importação falhar ao decifrar.
              const externalUserId = `e2e-${granted.user}-pessoa`;
              const accessTokenEnc = new SecretCipher({ TOKEN_ENCRYPTION_KEY: encryptionKey }).encrypt(
                'token-falso-do-e2e',
              );
              const existing = await tx.socialGrant.findFirst({
                where: { locationId, authProvider: 'META_FACEBOOK', externalUserId, status: 'ACTIVE' },
              });
              const grant = existing
                ? await tx.socialGrant.update({
                    where: { id: existing.id },
                    data: { accessTokenEnc, refreshTokenEnc: null, accessExpiresAt: null },
                  })
                : await tx.socialGrant.create({
                    data: {
                      locationId,
                      authProvider: 'META_FACEBOOK',
                      externalUserId,
                      status: 'ACTIVE',
                      accessTokenEnc,
                      scopes: [],
                      createdByUserId: data.users[granted.user]!,
                    },
                  });
              await tx.socialAccount.update({
                where: { id: row.id },
                data: {
                  grantId: grant.id,
                  name: granted.name,
                  username: granted.username,
                  connectedByUserId: data.users[granted.user]!,
                },
              });
            }
          }
          return ids;
        }),
      );
    }

    const seedPosts = async (
      locationId: string,
      userId: string,
      accountId: string,
      posts: { caption: string; runAt: Date }[],
    ) =>
      runInTenant({ agencyId: E2E.agencyId, locationId }, () =>
        prisma.tenantTransaction(async (tx) => {
          const ids = posts.map(() => randomUUID());
          await tx.post.createMany({
            data: posts.map((post, i) => ({
              id: ids[i]!,
              locationId,
              caption: post.caption,
              searchText: normalizeSearch(post.caption),
              createdBy: userId,
            })),
          });
          // O gatilho `post_targets_refresh_post` deriva status e scheduled_at dos posts.
          await tx.postTarget.createMany({
            data: posts.map((post, i) => ({
              postId: ids[i]!,
              locationId,
              accountId,
              platform: 'FACEBOOK' as const,
              format: 'TEXT' as const,
              status: 'SCHEDULED' as const,
              runAt: post.runAt,
            })),
          });
          return ids;
        }),
      );

    // Lista (CMP-10.2): 5 posts agendados no mês B, dias 5 a 9, às 10:00.
    await seedPosts(
      E2E.locationId,
      data.users['manager']!,
      accountIds[E2E.locationId]!['FACEBOOK']!,
      Array.from({ length: 5 }, (_, i) => ({ caption: `E2E lote ${i + 1}`, runAt: at(monthB, 5 + i, 10) })),
    );
    // Volume (CMP-NF1): 500 posts no mês A da sub-conta de volume, espalhados por dia e hora.
    await seedPosts(
      E2E.volumeLocationId,
      data.users['perf']!,
      accountIds[E2E.volumeLocationId]!['FACEBOOK']!,
      Array.from({ length: E2E.volumePosts }, (_, i) => ({
        caption: `E2E volume ${i + 1}`,
        runAt: at(monthA, 1 + (i % 28), 8 + (i % 12), (i * 5) % 60),
      })),
    );

    // Aprovação (APR-03.5): 2 posts agendados no mês A, sem aprovação, que o link leva ao cliente.
    const approvalCaptions = ['E2E cliente aprova', 'E2E cliente pede ajuste'] as const;
    const [approveId, changesId] = await seedPosts(
      E2E.approvalLocationId,
      data.users['approver']!,
      accountIds[E2E.approvalLocationId]!['FACEBOOK']!,
      approvalCaptions.map((caption, i) => ({ caption, runAt: at(monthA, 3 + i, 10) })),
    );
    // Notificações (NOT-02.3): 1 post agendado no mês B, levado ao cliente por um link só desse mês.
    const notifyCaption = 'E2E cliente pede ajuste (notificação)';
    const [notifyId] = await seedPosts(
      E2E.approvalLocationId,
      data.users['approver']!,
      accountIds[E2E.approvalLocationId]!['FACEBOOK']!,
      [{ caption: notifyCaption, runAt: at(monthB, 10, 10) }],
    );

    // Categorias e tags (spec 12): dois posts agendados sem marcação no mês A (um é marcado no
    // composer e o filtro do calendário mostra só ele) e um post publicado há 2 dias com categoria e
    // métricas, para o "Desempenho por" das Estatísticas (período padrão: 30 dias).
    const labelsCaptions = ['E2E post para marcar', 'E2E post sem marcação'] as const;
    const [markedId, otherId] = await seedPosts(
      E2E.labelsLocationId,
      data.users['categorias']!,
      accountIds[E2E.labelsLocationId]!['FACEBOOK']!,
      labelsCaptions.map((caption, i) => ({ caption, runAt: at(monthA, 6 + i, 10) })),
    );
    const publishedCategory = 'Institucional E2E';
    await runInTenant({ agencyId: E2E.agencyId, locationId: E2E.labelsLocationId }, () =>
      prisma.tenantTransaction(async (tx) => {
        const locationId = E2E.labelsLocationId;
        const category = await tx.postCategory.create({
          data: {
            locationId,
            name: publishedCategory,
            nameKey: labelKey(publishedCategory),
            color: 'BLUE',
            createdBy: data.users['categorias']!,
          },
        });
        const caption = 'E2E publicado com categoria';
        const post = await tx.post.create({
          data: {
            locationId,
            caption,
            searchText: normalizeSearch(caption),
            createdBy: data.users['categorias']!,
            categoryId: category.id,
          },
        });
        const publishedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
        const target = await tx.postTarget.create({
          data: {
            postId: post.id,
            locationId,
            accountId: accountIds[locationId]!['FACEBOOK']!,
            platform: 'FACEBOOK',
            format: 'TEXT',
            status: 'PUBLISHED',
            runAt: publishedAt,
            publishedAt,
            externalId: 'e2e-categorias-publicado',
          },
        });
        await tx.postMetric.create({
          data: {
            targetId: target.id,
            locationId,
            stage: 'T24H',
            reach: 200,
            views: 300,
            likes: 12,
            comments: 3,
            shares: 1,
            collectedAt: new Date(),
            done: true,
          },
        });
      }),
    );

    // Metas (spec 13): 3 posts publicados neste mês (local), cada um com alcance 100 e engajamento 5
    // (4 curtidas + 1 comentário): KPIs do mês = 3 posts e taxa de engajamento de 5%.
    await runInTenant({ agencyId: E2E.agencyId, locationId: E2E.goalsLocationId }, () =>
      prisma.tenantTransaction(async (tx) => {
        const locationId = E2E.goalsLocationId;
        // Até 1 h atrás, sem sair do mês atual (o primeiro segundo do mês é o limite).
        const monthFloor = at(monthStart(0), 1, 0).getTime() + 1000;
        for (let i = 0; i < 3; i++) {
          const caption = `E2E meta publicado ${i + 1}`;
          const post = await tx.post.create({
            data: {
              locationId,
              caption,
              searchText: normalizeSearch(caption),
              createdBy: data.users['metas']!,
            },
          });
          const publishedAt = new Date(Math.max(Date.now() - (60 - i * 10) * 60 * 1000, monthFloor));
          const target = await tx.postTarget.create({
            data: {
              postId: post.id,
              locationId,
              accountId: accountIds[locationId]!['FACEBOOK']!,
              platform: 'FACEBOOK',
              format: 'TEXT',
              status: 'PUBLISHED',
              runAt: publishedAt,
              publishedAt,
              externalId: `e2e-metas-publicado-${i + 1}`,
            },
          });
          await tx.postMetric.create({
            data: {
              targetId: target.id,
              locationId,
              stage: 'T1H',
              reach: 100,
              views: 150,
              likes: 4,
              comments: 1,
              shares: 0,
              saves: 0,
              collectedAt: new Date(),
            },
          });
        }
      }),
    );

    // Histórico (spec 15): um post já publicado pelo CRM no Instagram do histórico, com o mesmo id
    // da rede de um dos nativos do adapter falso: a importação o ignora (HIS-02.2).
    const historySystemCaption = 'E2E publicado pelo CRM antes da importação';
    const historyAccountId = accountIds[E2E.historyLocationId]!['INSTAGRAM']!;
    await runInTenant({ agencyId: E2E.agencyId, locationId: E2E.historyLocationId }, () =>
      prisma.tenantTransaction(async (tx) => {
        const locationId = E2E.historyLocationId;
        const post = await tx.post.create({
          data: {
            locationId,
            caption: historySystemCaption,
            searchText: normalizeSearch(historySystemCaption),
            createdBy: data.users['historico']!,
          },
        });
        const publishedAt = new Date(Date.now() - 5 * DAY_MS - 2 * 60 * 60 * 1000);
        await tx.postTarget.create({
          data: {
            postId: post.id,
            locationId,
            accountId: historyAccountId,
            platform: 'INSTAGRAM',
            format: 'PHOTO',
            status: 'PUBLISHED',
            attempt: 1,
            runAt: publishedAt,
            publishedAt,
            externalId: HISTORY_SYSTEM_EXTERNAL_ID,
          },
        });
      }),
    );

    // Colaboração (spec 16): uma foto 1080×1080 `READY` (o publisher falso não lê o arquivo) e um
    // post do Instagram agendado no mês A sem colaboradores, que o filtro "Em colaboração: não" mostra.
    const collabAccountId = accountIds[E2E.collabLocationId]!['INSTAGRAM']!;
    const collabAssetName = 'colab-e2e.jpg';
    const collabPlainCaption = 'E2E Instagram sem colaboração';
    await runInTenant({ agencyId: E2E.agencyId, locationId: E2E.collabLocationId }, () =>
      prisma.tenantTransaction(async (tx) => {
        const locationId = E2E.collabLocationId;
        const asset = {
          locationId,
          kind: 'IMAGE' as const,
          fileName: collabAssetName,
          storageKey: `locations/${locationId}/assets/${E2E.collabAssetId}`,
          mime: 'image/jpeg',
          sizeBytes: 120_000,
          width: 1080,
          height: 1080,
          status: 'READY' as const,
          createdBy: data.users['colab']!,
        };
        await tx.asset.upsert({
          where: { id: E2E.collabAssetId },
          create: { id: E2E.collabAssetId, ...asset },
          update: asset,
        });
        const post = await tx.post.create({
          data: {
            locationId,
            caption: collabPlainCaption,
            searchText: normalizeSearch(collabPlainCaption),
            createdBy: data.users['colab']!,
          },
        });
        await tx.postMedia.create({
          data: { postId: post.id, locationId, assetId: E2E.collabAssetId, position: 0 },
        });
        await tx.postTarget.create({
          data: {
            postId: post.id,
            locationId,
            accountId: collabAccountId,
            platform: 'INSTAGRAM',
            format: 'PHOTO',
            status: 'SCHEDULED',
            runAt: at(monthA, 12, 10),
          },
        });
      }),
    );

    writeFileSync(
      out,
      JSON.stringify(
        {
          monthA,
          monthB,
          accounts: accountIds[E2E.locationId],
          approvalPosts: {
            approve: { id: approveId, caption: approvalCaptions[0] },
            changes: { id: changesId, caption: approvalCaptions[1] },
          },
          notifyPost: { id: notifyId, caption: notifyCaption },
          labels: {
            marked: { id: markedId, caption: labelsCaptions[0] },
            other: { id: otherId, caption: labelsCaptions[1] },
            publishedCategory,
          },
          history: {
            accountId: historyAccountId,
            accountName: 'Instagram Histórico E2E',
            systemCaption: historySystemCaption,
            natives: historyNatives(Date.now()),
          },
          collab: {
            accountName: GRANT_ACCOUNTS[E2E.collabLocationId]!.name,
            username: GRANT_ACCOUNTS[E2E.collabLocationId]!.username!,
            assetName: collabAssetName,
            plainCaption: collabPlainCaption,
          },
        },
        null,
        2,
      ),
    );
    process.stdout.write('Dados do E2E prontos.\n');
  } finally {
    await prisma.onModuleDestroy();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Falha nos dados do E2E.'}\n`);
  process.exit(1);
});
