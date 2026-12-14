import { Module } from '@nestjs/common';
import { WorkerHeartbeatService } from './worker-heartbeat.service';

/** Só no processo `worker`. */
@Module({ providers: [WorkerHeartbeatService] })
export class WorkerHeartbeatModule {}
