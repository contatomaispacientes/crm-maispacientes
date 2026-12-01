import { Module } from '@nestjs/common';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { MembersService } from './members.service';

@Module({
  controllers: [LocationsController],
  providers: [LocationsService, MembersService],
})
export class TenancyModule {}
