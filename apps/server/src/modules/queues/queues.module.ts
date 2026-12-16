import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PostsDispatchModule } from '../posts/posts-dispatch.module';
import { PostsModule } from '../posts/posts.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { QueueFillService } from './queue-fill.service';
import { QUEUES_QUEUE } from './queue-jobs';
import { QueuesController } from './queues.controller';
import { QueuesService } from './queues.service';
import { QueuesTimezoneHook } from './queues-timezone.hook';

/**
 * Filas evergreen na api (spec 11): os posts nascem e saem pelo `PostsService`. A fila BullMQ
 * `queues` recebe as novas tentativas de preenchimento e o preenchimento depois de mudar o fuso.
 */
@Module({
  imports: [
    PostsModule,
    PostsDispatchModule,
    TenancyModule,
    BullModule.registerQueue({ name: QUEUES_QUEUE }),
  ],
  controllers: [QueuesController],
  providers: [QueuesService, QueueFillService, QueuesTimezoneHook],
})
export class QueuesModule {}
