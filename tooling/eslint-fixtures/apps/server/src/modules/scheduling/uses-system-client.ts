// Deve passar: o scheduler é o único consumidor do cliente sem RLS (ADR-002).
import { SystemPrismaService } from '../../prisma/system-prisma.service';

export const allowed = SystemPrismaService;
