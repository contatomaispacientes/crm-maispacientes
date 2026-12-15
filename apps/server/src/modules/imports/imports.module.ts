import { Module } from '@nestjs/common';
import { PostsModule } from '../posts/posts.module';
import { PostsDispatchModule } from '../posts/posts-dispatch.module';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';

/** Importação de posts por CSV (spec 06, seção 3.5). Os posts nascem pelo `PostsService`. */
@Module({
  imports: [PostsModule, PostsDispatchModule],
  controllers: [ImportsController],
  providers: [ImportsService],
})
export class ImportsModule {}
