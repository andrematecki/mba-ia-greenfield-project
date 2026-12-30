import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-processing.constants';
import { VideosModule } from '../videos/videos.module';
import { MediaService } from './media.service';
import { VideoProcessingProcessor } from './video-processing.processor';

/**
 * Consumer side of the `video-processing` queue. Loaded only by the worker
 * entrypoint: `AppModule` must not import it, so the API never consumes jobs.
 */
@Module({
  imports: [
    VideosModule,
    StorageModule,
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
  ],
  providers: [MediaService, VideoProcessingProcessor],
})
export class VideoProcessingModule {}
