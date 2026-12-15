import { Module } from '@nestjs/common';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { MembersService } from './members.service';

@Module({
  controllers: [LocationsController],
  providers: [LocationsService, MembersService],
  // A aprovação (spec 08) devolve a sub-conta com o modo novo.
  exports: [LocationsService],
})
export class TenancyModule {}
