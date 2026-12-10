import { Module } from '@nestjs/common';
import { NoopPostDispatcher, PostDispatcher } from './post-dispatcher';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';

/** Posts e destinos (spec 02). */
@Module({
  controllers: [PostsController],
  providers: [PostsService, { provide: PostDispatcher, useClass: NoopPostDispatcher }],
})
export class PostsModule {}
