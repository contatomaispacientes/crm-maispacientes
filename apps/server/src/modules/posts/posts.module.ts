import { Module } from '@nestjs/common';
import { PostsController } from './posts.controller';
import { PostsService } from './posts.service';

/** Posts e destinos (spec 02). */
@Module({
  controllers: [PostsController],
  providers: [PostsService],
})
export class PostsModule {}
