import { Injectable, type OnModuleInit } from '@nestjs/common';
import { LocationsService } from '../tenancy/locations.service';
import { QueueFillService } from './queue-fill.service';

/**
 * FIL-03.6: quando o fuso da sub-conta muda, o mesmo horário local cai noutro instante. As filas
 * dela voltam a ser preenchidas no worker, que tira os posts intocados fora do horário.
 */
@Injectable()
export class QueuesTimezoneHook implements OnModuleInit {
  constructor(
    private readonly locations: LocationsService,
    private readonly fill: QueueFillService,
  ) {}

  onModuleInit(): void {
    this.locations.onTimezoneChanged(({ agencyId, locationId }) =>
      this.fill.enqueueLocation(agencyId, locationId),
    );
  }
}
