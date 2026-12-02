/**
 * Seed de volume (FND-NF1): `pnpm db:seed:volume`. Só para medir carga em dev (`pnpm load`).
 * Cria sub-contas "Carga NN", assets, registros de auditoria, usuários MEMBER e um grupo de ADMIN
 * (os tokens deles espalham as requisições do teste de carga pelo limite por usuário).
 * Roda como `crm_app`, com o RLS valendo, uma transação por sub-conta. Idempotente: só completa o
 * que falta. Pré-requisito: `pnpm db:seed` (agência e OWNER). Recusa rodar em produção.
 * Nunca escreve e-mail nem senha na saída.
 */
import { randomUUID } from 'node:crypto';
import { SEED_AGENCY_ID } from './seed';
import { runInTenant } from '../src/common/tenant/tenant-context';
import { AppPrismaService } from '../src/prisma/app-prisma.service';

const LOAD_EMAIL_DOMAIN = 'carga.local';
const BATCH = 2_000;
const AUDIT_ACTIONS = ['location.updated', 'user.role_changed', 'auth.login_failed', 'asset.deleted'];

export interface VolumeConfig {
  locations: number;
  assets: number;
  auditLogs: number;
  members: number;
  admins: number;
}

const intFromEnv = (name: string, fallback: number): number => {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} precisa ser um inteiro >= 0.`);
  return value;
};

export const readVolumeConfig = (): VolumeConfig => ({
  locations: intFromEnv('LOAD_LOCATIONS', 50),
  assets: intFromEnv('LOAD_ASSETS', 100_000),
  auditLogs: intFromEnv('LOAD_AUDIT_LOGS', 100_000),
  members: intFromEnv('LOAD_MEMBERS', 5_000),
  admins: intFromEnv('LOAD_ADMINS', 100),
});

const pad = (n: number, size = 4) => String(n).padStart(size, '0');

function* chunks<T>(items: T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

const MIMES = [
  { mime: 'image/jpeg', kind: 'IMAGE' as const, ext: 'jpg' },
  { mime: 'image/png', kind: 'IMAGE' as const, ext: 'png' },
  { mime: 'video/mp4', kind: 'VIDEO' as const, ext: 'mp4' },
];

export async function seedVolume(databaseUrl: string, ownerEmail: string, config: VolumeConfig) {
  const prisma = new AppPrismaService({ DATABASE_URL: databaseUrl });
  const log = (message: string) => process.stdout.write(`${message}\n`);
  try {
    return await runInTenant({ agencyId: SEED_AGENCY_ID }, async () => {
      const owner = await prisma.db.user.findFirst({
        where: { email: ownerEmail, agencyId: SEED_AGENCY_ID },
      });
      if (!owner) throw new Error('OWNER do seed não encontrado: rode `pnpm db:seed` antes.');

      // Usuários (classe Sistema, sem RLS): e-mail único; `skipDuplicates` torna idempotente.
      const users = [
        ...Array.from({ length: config.admins }, (_, i) => ({ n: i, role: 'ADMIN' as const, tag: 'adm' })),
        ...Array.from({ length: config.members }, (_, i) => ({ n: i, role: 'MEMBER' as const, tag: 'mem' })),
      ].map(({ n, role, tag }) => ({
        agencyId: SEED_AGENCY_ID,
        name: `Carga ${tag === 'adm' ? 'Admin' : 'Membro'} ${pad(n)}`,
        email: `carga-${tag}-${pad(n)}@${LOAD_EMAIL_DOMAIN}`,
        agencyRole: role,
      }));
      let createdUsers = 0;
      for (const batch of chunks(users, BATCH)) {
        createdUsers += (await prisma.db.user.createMany({ data: batch, skipDuplicates: true })).count;
      }
      log(`Usuários de carga: ${createdUsers} novos.`);

      // Sub-contas (classe Agência).
      const locationNames = Array.from({ length: config.locations }, (_, i) => `Carga ${pad(i + 1, 2)}`);
      const existing = await prisma.db.location.findMany({
        where: { agencyId: SEED_AGENCY_ID, name: { in: locationNames } },
      });
      const have = new Set(existing.map((l) => l.name));
      const missing = locationNames.filter((name) => !have.has(name));
      if (missing.length > 0) {
        await prisma.db.location.createMany({
          data: missing.map((name) => ({ agencyId: SEED_AGENCY_ID, name })),
        });
      }
      const locations = await prisma.db.location.findMany({
        where: { agencyId: SEED_AGENCY_ID, name: { in: locationNames } },
        orderBy: { name: 'asc' },
      });
      log(`Sub-contas de carga: ${locations.length} (${missing.length} novas).`);

      // Assets (classe Tenant): uma sub-conta por vez, no contexto dela.
      const perLocation = locations.length > 0 ? Math.ceil(config.assets / locations.length) : 0;
      const now = Date.now();
      let createdAssets = 0;
      for (const location of locations) {
        await runInTenant({ agencyId: SEED_AGENCY_ID, locationId: location.id }, async () => {
          const have = await prisma.db.asset.count({ where: { locationId: location.id } });
          const rows = Array.from({ length: Math.max(0, perLocation - have) }, (_, i) => {
            const id = randomUUID();
            const { mime, kind, ext } = MIMES[i % MIMES.length]!;
            const createdAt = new Date(now - (have + i) * 60_000);
            return {
              id,
              locationId: location.id,
              kind,
              fileName: `post-${pad(have + i, 5)}.${ext}`,
              storageKey: `locations/${location.id}/assets/${id}`,
              mime,
              sizeBytes: BigInt(50_000 + (((have + i) * 7_919) % 9_000_000)),
              status: 'READY' as const,
              createdBy: owner.id,
              createdAt,
              updatedAt: createdAt,
            };
          });
          for (const batch of chunks(rows, BATCH)) {
            createdAssets += (await prisma.db.asset.createMany({ data: batch })).count;
          }
        });
      }
      log(`Assets de carga: ${createdAssets} novos (${perLocation} por sub-conta).`);

      // Auditoria (classe Agência). Completa até o total de registros de carga (entity 'load').
      const haveAudit = await prisma.db.auditLog.count({ where: { entity: 'load' } });
      const auditRows = Array.from({ length: Math.max(0, config.auditLogs - haveAudit) }, (_, i) => ({
        agencyId: SEED_AGENCY_ID,
        locationId: locations.length > 0 ? locations[i % locations.length]!.id : null,
        userId: owner.id,
        action: AUDIT_ACTIONS[i % AUDIT_ACTIONS.length]!,
        entity: 'load',
        entityId: String(haveAudit + i),
        createdAt: new Date(now - (haveAudit + i) * 30_000),
      }));
      for (const batch of chunks(auditRows, BATCH)) {
        await prisma.db.auditLog.createMany({ data: batch });
      }
      log(`Registros de auditoria de carga: ${auditRows.length} novos.`);

      return { createdUsers, createdAssets, createdAudit: auditRows.length };
    });
  } finally {
    await prisma.onModuleDestroy();
  }
}

async function main() {
  if (process.env['NODE_ENV'] === 'production') throw new Error('Seed de volume não roda em produção.');
  const databaseUrl = process.env['DATABASE_URL'];
  const ownerEmail = process.env['SEED_OWNER_EMAIL'];
  if (!databaseUrl || !ownerEmail)
    throw new Error('Defina DATABASE_URL e SEED_OWNER_EMAIL (apps/server/.env).');
  await seedVolume(databaseUrl, ownerEmail, readVolumeConfig());
  process.stdout.write('Seed de volume concluído.\n');
}

if (typeof require !== 'undefined' && require.main === module) {
  main().catch((error: unknown) => {
    const message =
      error instanceof Error && error.name === 'Error' ? error.message : 'Seed de volume falhou.';
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
