import { Global, Module } from '@nestjs/common';
import { AppPrismaService } from './app-prisma.service';
import { SystemPrismaService } from './system-prisma.service';

/** Os dois clientes do ADR-002. O de sistema só é importável em scheduling/health (lint). */
@Global()
@Module({
  providers: [AppPrismaService, SystemPrismaService],
  exports: [AppPrismaService, SystemPrismaService],
})
export class PrismaModule {}
