import { Module } from '@nestjs/common';
import { PostsDispatchModule } from '../posts/posts-dispatch.module';
import { PostsModule } from '../posts/posts.module';
import { QueueFillService } from './queue-fill.service';
import { QueuesController } from './queues.controller';
import { QueuesService } from './queues.service';

/** Filas evergreen na api (spec 11): os posts nascem e saem pelo `PostsService`. */
@Module({
  imports: [PostsModule, PostsDispatchModule],
  controllers: [QueuesController],
  providers: [QueuesService, QueueFillService],
})
export class QueuesModule {}
