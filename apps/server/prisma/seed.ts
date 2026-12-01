/**
 * Seed (FND-01.5): `pnpm db:seed`.
 * Cria a agência e o OWNER; fora de produção, também as sub-contas e os usuários de exemplo.
 * Idempotente: só cria o que falta e nunca sobrescreve o que existe (nem senhas).
 * Roda como `crm_app`, com o RLS valendo, no contexto da agência do seed.
 * Nunca escreve senha nem e-mail na saída.
 */
import { EmailSchema, PASSWORD_MAX, passwordProblemLabels, validatePassword, z } from '@crmsociais/shared';
import { hashPassword } from '../src/common/security/password-hasher';
import { runInTenant } from '../src/common/tenant/tenant-context';
import type { AgencyRole, LocationRole } from '../src/generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../src/prisma/app-prisma.service';

/** ID fixo: é como a segunda execução reencontra a agência (o RLS filtra `agencies` pelo id). */
export const SEED_AGENCY_ID = '5eed0000-0000-4000-8000-000000000001';
const AGENCY_NAME = 'Mais Pacientes';
const OWNER_NAME = 'Dono da agência';

/** O primeiro item é a sub-conta dos vínculos; a segunda fica sem membros (teste de isolamento). */
const EXAMPLE_LOCATIONS = ['Clínica Exemplo A', 'Clínica Exemplo B'] as const;

interface ExampleUser {
  email: string;
  name: string;
  agencyRole: AgencyRole;
  locationRole?: LocationRole;
}

const EXAMPLE_USERS: ExampleUser[] = [
  { email: 'admin@crmsociais.local', name: 'Admin de exemplo', agencyRole: 'ADMIN' },
  {
    email: 'manager@crmsociais.local',
    name: 'Social media de exemplo',
    agencyRole: 'MEMBER',
    locationRole: 'MANAGER',
  },
  {
    email: 'editor@crmsociais.local',
    name: 'Redator de exemplo',
    agencyRole: 'MEMBER',
    locationRole: 'EDITOR',
  },
  {
    email: 'viewer@crmsociais.local',
    name: 'Analista de exemplo',
    agencyRole: 'MEMBER',
    locationRole: 'VIEWER',
  },
];

/** Erro com mensagem segura para mostrar no terminal (sem valores recebidos). */
export class SeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedError';
  }
}

/** Só troca a mensagem de ausência; as outras (tamanho, formato) ficam as do zod. */
const required = {
  error: (issue: { input?: unknown }) => (issue.input === undefined ? 'obrigatória' : undefined),
};

const SeedEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string(required).min(1),
  SEED_OWNER_EMAIL: z.string(required).pipe(EmailSchema),
  SEED_OWNER_PASSWORD: z.string(required).max(PASSWORD_MAX),
});

export type SeedEnv = z.infer<typeof SeedEnvSchema>;

export function parseSeedEnv(raw: Record<string, string | undefined>): SeedEnv {
  const result = SeedEnvSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.map(String).join('.')}: ${i.message}`);
    throw new SeedError(['Variáveis de ambiente inválidas:', ...lines].join('\n'));
  }
  const env = result.data;

  // A senha do OWNER também vai para os usuários de exemplo: a política vale para todos eles.
  const emails = [env.SEED_OWNER_EMAIL, ...exampleUsers(env).map((u) => u.email)];
  const problems = new Set(emails.flatMap((email) => validatePassword(env.SEED_OWNER_PASSWORD, email)));
  if (problems.size > 0) {
    const reasons = [...problems].map((p) => `  - ${passwordProblemLabels[p]}`);
    throw new SeedError(['SEED_OWNER_PASSWORD fora da política de senha:', ...reasons].join('\n'));
  }
  return env;
}

const isProduction = (env: Pick<SeedEnv, 'NODE_ENV'>) => env.NODE_ENV === 'production';
const exampleUsers = (env: Pick<SeedEnv, 'NODE_ENV'>) => (isProduction(env) ? [] : EXAMPLE_USERS);

async function ensureUser(tx: TenantTx, user: ExampleUser, password: string) {
  // `users` não tem RLS (classe Sistema): a agência é conferida aqui.
  const found = await tx.user.findUnique({ where: { email: user.email } });
  if (found) {
    if (found.agencyId !== SEED_AGENCY_ID) {
      throw new SeedError('Um dos e-mails do seed já pertence a um usuário de outra agência.');
    }
    return { record: found, created: false };
  }
  const record = await tx.user.create({
    data: {
      agencyId: SEED_AGENCY_ID,
      name: user.name,
      email: user.email,
      agencyRole: user.agencyRole,
      passwordHash: await hashPassword(password),
    },
  });
  return { record, created: true };
}

async function ensureLocation(tx: TenantTx, name: string) {
  // Em qualquer status: uma sub-conta de exemplo arquivada em dev não é recriada.
  const found = await tx.location.findFirst({ where: { agencyId: SEED_AGENCY_ID, name } });
  return found ?? tx.location.create({ data: { agencyId: SEED_AGENCY_ID, name } });
}

/** Tudo numa transação só: com erro no meio, nada fica gravado. */
export async function seed(env: SeedEnv): Promise<{ createdUsers: number }> {
  const prisma = new AppPrismaService(env);
  try {
    return await runInTenant({ agencyId: SEED_AGENCY_ID }, () =>
      prisma.tenantTransaction(async (tx) => {
        await tx.agency.upsert({
          where: { id: SEED_AGENCY_ID },
          create: { id: SEED_AGENCY_ID, name: AGENCY_NAME },
          update: {},
        });

        const owner: ExampleUser = { email: env.SEED_OWNER_EMAIL, name: OWNER_NAME, agencyRole: 'OWNER' };
        let createdUsers = 0;
        const users = [];
        for (const user of [owner, ...exampleUsers(env)]) {
          const { record, created } = await ensureUser(tx, user, env.SEED_OWNER_PASSWORD);
          if (created) createdUsers += 1;
          users.push({ record, locationRole: user.locationRole });
        }

        if (!isProduction(env)) {
          const [locationA] = [
            await ensureLocation(tx, EXAMPLE_LOCATIONS[0]),
            await ensureLocation(tx, EXAMPLE_LOCATIONS[1]),
          ];
          for (const { record, locationRole } of users) {
            // Só MEMBER tem vínculo; se o papel foi trocado em dev, o vínculo não é recriado.
            if (!locationRole || record.agencyRole !== 'MEMBER') continue;
            await tx.locationUser.upsert({
              where: { locationId_userId: { locationId: locationA.id, userId: record.id } },
              create: {
                locationId: locationA.id,
                userId: record.id,
                agencyId: SEED_AGENCY_ID,
                role: locationRole,
              },
              update: {},
            });
          }
        }

        return { createdUsers };
      }),
    );
  } finally {
    await prisma.onModuleDestroy();
  }
}

async function main() {
  const env = parseSeedEnv(process.env);
  const { createdUsers } = await seed(env);
  process.stdout.write(
    `Seed concluído (${isProduction(env) ? 'produção: agência e OWNER' : 'com dados de exemplo'}). ` +
      `Usuários criados agora: ${createdUsers}.\n`,
  );
}

// Só executa quando chamado direto (os testes importam as funções acima).
if (typeof require !== 'undefined' && require.main === module) {
  main().catch((error: unknown) => {
    // Erro inesperado: só o nome, porque a mensagem do Prisma pode trazer os dados da operação.
    const message =
      error instanceof SeedError
        ? error.message
        : `Seed falhou (${error instanceof Error ? error.name : 'erro desconhecido'}). Confira o banco e as migrations.`;
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
