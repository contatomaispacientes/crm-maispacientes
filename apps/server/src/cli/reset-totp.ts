/**
 * Redefine as 2 etapas direto no servidor (FND-03.6), para o único OWNER sem o celular:
 * `node dist/cli/reset-totp.js <email>` (em dev, `pnpm --filter @crmsociais/server reset-totp <email>`).
 * Nunca escreve o e-mail na saída. Sem rate limit nem sessão: quem roda já tem acesso ao servidor.
 */
import { EmailSchema } from '@crmsociais/shared';
import { runInTenant } from '../common/tenant/tenant-context';
import { type Env, EnvValidationError, parseEnv } from '../config/env';
import { AuditService } from '../modules/audit/audit.service';
import { resetTotp } from '../modules/users/reset-totp';
import { AppPrismaService } from '../prisma/app-prisma.service';

type RawEnv = Record<string, string | undefined>;

async function reset(env: Env, email: string): Promise<boolean> {
  const prisma = new AppPrismaService(env);
  try {
    // `users` não tem RLS (classe Sistema): a conta é achada antes de haver agência no contexto.
    const user = await prisma.db.user.findUnique({
      where: { email },
      select: { id: true, agencyId: true },
    });
    if (!user) return false;
    await runInTenant({ agencyId: user.agencyId }, () =>
      prisma.tenantTransaction((tx) => resetTotp(tx, new AuditService(prisma, env), user, 'cli')),
    );
    return true;
  } finally {
    await prisma.onModuleDestroy();
  }
}

/** `false` quando não há conta com o e-mail. */
export function resetTotpByEmail(rawEnv: RawEnv, email: string): Promise<boolean> {
  return reset(parseEnv(rawEnv), EmailSchema.parse(email));
}

/** Devolve o código de saída do processo. */
export async function runResetTotpCli(
  args: string[],
  rawEnv: RawEnv,
  write: (line: string) => void,
): Promise<number> {
  const email = EmailSchema.safeParse(args[0]);
  if (args.length !== 1 || !email.success) {
    write('Uso: reset-totp <e-mail da conta>');
    return 1;
  }
  try {
    if (!(await resetTotpByEmail(rawEnv, email.data))) {
      write('Nenhuma conta com esse e-mail.');
      return 1;
    }
    write('Verificação em duas etapas redefinida e sessões encerradas.');
    return 0;
  } catch (error) {
    // Erro inesperado: só o nome, porque a mensagem do Prisma pode trazer os dados da operação.
    write(
      error instanceof EnvValidationError
        ? error.message
        : `Falhou (${error instanceof Error ? error.name : 'erro desconhecido'}). Confira o banco.`,
    );
    return 1;
  }
}

// Só executa quando chamado direto (os testes importam as funções acima).
if (typeof require !== 'undefined' && require.main === module) {
  void runResetTotpCli(process.argv.slice(2), process.env, (line) => process.stdout.write(`${line}\n`)).then(
    (code) => {
      process.exitCode = code;
    },
  );
}
