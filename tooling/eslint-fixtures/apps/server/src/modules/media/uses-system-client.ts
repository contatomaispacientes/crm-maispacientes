// Deve falhar 2 vezes: módulo de domínio importando o cliente sem RLS (ADR-002).
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import type { SystemPrismaService as SystemClient } from '../../prisma/system-prisma.service.js';

export const leaked: [typeof SystemPrismaService, SystemClient | null] = [SystemPrismaService, null];
