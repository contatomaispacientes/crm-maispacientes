import { Module } from '@nestjs/common';
import { CalendarService } from './calendar.service';
import { ApiPostDispatcher, PostDispatcher } from './post-dispatcher';
import { PostsController } from './posts.controller';
import { PostsDispatchModule } from './posts-dispatch.module';
import { PostsService } from './posts.service';

/** Posts e destinos (spec 02). */
@Module({
  imports: [PostsDispatchModule],
  controllers: [PostsController],
  providers: [PostsService, CalendarService, { provide: PostDispatcher, useClass: ApiPostDispatcher }],
})
export class PostsModule {}
