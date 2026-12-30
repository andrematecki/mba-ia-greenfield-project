import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { obliterateTestQueue } from '../test/queue';
import { User } from '../users/entities/user.entity';
import { VideoProcessingProcessor } from '../video-processing/video-processing.processor';
import { Video } from '../videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-processing.constants';
import { WorkerModule } from './worker.module';

describe('WorkerModule (integration)', () => {
  let module: TestingModule;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    // Runs the lifecycle like `createApplicationContext` does: connects the
    // DataSource (real Postgres) and starts the BullMQ worker (real Valkey).
    await module.init();
  }, 30000);

  afterAll(async () => {
    await obliterateTestQueue(
      module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE)),
    );
    await module.close();
  });

  it('should resolve the VideoProcessingProcessor with its worker running', () => {
    const processor = module.get(VideoProcessingProcessor);

    expect(processor).toBeInstanceOf(VideoProcessingProcessor);
    expect(processor.worker.isRunning()).toBe(true);
  });

  it('should connect the DataSource with the full entity graph auto-loaded', () => {
    const dataSource = module.get(DataSource);

    expect(dataSource.isInitialized).toBe(true);
    // Video → Channel → User: the inverse relation needs every entity loaded.
    expect(dataSource.hasMetadata(Video)).toBe(true);
    expect(dataSource.hasMetadata(User)).toBe(true);
  });

  it('should consume the queue under the test prefix, never the dev one', () => {
    const processor = module.get(VideoProcessingProcessor);

    expect(processor.worker.opts.prefix).toBe(process.env.QUEUE_PREFIX);
    expect(processor.worker.opts.prefix).toMatch(/-test$/);
  });
});
