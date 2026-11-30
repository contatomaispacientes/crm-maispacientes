// Deve passar: o health check pode usar o cliente de sistema (ADR-002).
import { SystemPrismaService } from '../../prisma/system-prisma.service';

export const allowed = SystemPrismaService;
