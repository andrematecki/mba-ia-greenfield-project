import { Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { configModuleOptions } from '../config/config-module.options';
import { typeOrmModuleAsyncOptions } from '../database/typeorm-options';
import { QueueModule } from '../queue/queue.module';
import { UsersModule } from '../users/users.module';
import { VideoProcessingModule } from '../video-processing/video-processing.module';

/**
 * Root module of the video worker entrypoint (`src/worker.ts`): same config and
 * database as the API, plus the `video-processing` consumer. No controllers.
 */
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      ...typeOrmModuleAsyncOptions,
    }),
    QueueModule,
    // `autoLoadEntities` only sees entities registered via `forFeature`. `Channel`
    // (loaded through VideosModule) has an inverse relation to `User`, so the
    // User metadata must be registered too, or the DataSource fails to build.
    UsersModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule implements OnApplicationShutdown {
  private readonly logger = new Logger(WorkerModule.name);

  // Runs after every module was destroyed — the BullMQ worker is already closed.
  onApplicationShutdown(signal?: string): void {
    this.logger.log(`Video worker stopped (${signal ?? 'close'})`);
  }
}
