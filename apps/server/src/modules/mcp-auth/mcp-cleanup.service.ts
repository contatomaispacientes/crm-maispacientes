import { MCP_ORPHAN_CLIENT_DAYS } from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';

const DAY_MS = 86_400_000;
const BATCH_SIZE = 500;

export interface McpCleanupResult {
  codes: number;
  tokens: number;
  clients: number;
}

/**
 * Limpeza diária do conector (seção 3.5), no worker e sem tenant: códigos vencidos, tokens
 * vencidos há mais de 1 dia e clientes sem autorização há mais de 7 dias. As três tabelas são
 * classe Sistema; `mcp_authorizations` tem RLS e aqui não enxerga nada, então os clientes saem um
 * a um e a FK `ON DELETE RESTRICT` (que o Postgres confere sem RLS) recusa os que têm conexão.
 */
@Injectable()
export class McpCleanupService {
  constructor(private readonly prisma: AppPrismaService) {}

  async purge(now = new Date()): Promise<McpCleanupResult> {
    const db = this.prisma.db;
    const codes = await db.mcpAuthCode.deleteMany({ where: { expiresAt: { lt: now } } });
    const tokens = await db.mcpToken.deleteMany({
      where: { expiresAt: { lt: new Date(now.getTime() - DAY_MS) } },
    });

    const cutoff = new Date(now.getTime() - MCP_ORPHAN_CLIENT_DAYS * DAY_MS);
    let clients = 0;
    let afterId: string | undefined;
    for (;;) {
      // Quem emitiu token há pouco tem `last_used_at` recente: nem é tentado.
      const batch = await db.mcpClient.findMany({
        where: {
          createdAt: { lt: cutoff },
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }],
          ...(afterId && { id: { gt: afterId } }),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      for (const { id } of batch) {
        if (await this.deleteIfOrphan(id)) clients += 1;
      }
      if (batch.length < BATCH_SIZE) break;
      afterId = batch[batch.length - 1]!.id;
    }
    return { codes: codes.count, tokens: tokens.count, clients };
  }

  private async deleteIfOrphan(id: string): Promise<boolean> {
    try {
      await this.prisma.db.mcpClient.delete({ where: { id } });
      return true;
    } catch (error) {
      // Tem autorização (ativa ou revogada): a FK recusa e o cliente fica.
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2003', 'P2025'].includes(error.code)) {
        return false;
      }
      throw error;
    }
  }
}
