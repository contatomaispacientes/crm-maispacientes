import { Module } from '@nestjs/common';
import { BulkService } from './bulk.service';
import { CalendarService } from './calendar.service';
import { ApiPostDispatcher, PostDispatcher } from './post-dispatcher';
import { PostsController } from './posts.controller';
import { PostsDispatchModule } from './posts-dispatch.module';
import { PostsService } from './posts.service';
import { SeriesController } from './series.controller';
import { SeriesService } from './series.service';

/** Posts e destinos (spec 02) e as séries de repetição (spec 06). */
@Module({
  imports: [PostsDispatchModule],
  controllers: [PostsController, SeriesController],
  providers: [
    PostsService,
    CalendarService,
    BulkService,
    SeriesService,
    { provide: PostDispatcher, useClass: ApiPostDispatcher },
  ],
  // A importação CSV (spec 06) cria, agenda e apaga pelo mesmo service.
  exports: [PostsService],
})
export class PostsModule {}
