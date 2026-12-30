import { randomUUID } from 'crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Job, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import { QueueModule } from '../queue/queue.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { clearTestBucket } from '../test/minio';
import { obliterateTestQueue } from '../test/queue';
import {
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  createVideoFixtures,
  type VideoFixture,
  type VideoFixtureName,
} from '../test/video-fixtures';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { generateVideoCode } from '../videos/video-code.util';
import { VideoFailureReason } from '../videos/video-failure-reason';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../videos/video-processing.constants';
import { VideoProcessingModule } from './video-processing.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

// Fixtures are encoded by ffmpeg; the retry case waits for 2 backoffs (1 s + 2 s).
jest.setTimeout(60_000);

async function waitFor<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('VideoProcessingProcessor (integration)', () => {
  // The worker reads each original from the fixture key, so the fixtures live
  // under `videos/` and are removed with the thumbnails.
  const prefix = `videos/processor-fixtures-${randomUUID()}`;
  let module: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue<ProcessVideoJobData>;
  let fixtures: Record<VideoFixtureName, VideoFixture>;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, uploadConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        QueueModule,
        VideoProcessingModule,
      ],
    }).compile();
    dataSource = module.get(DataSource);
    storage = module.get(StorageService);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    await obliterateTestQueue(queue);
    // init() starts the in-process worker of @Processor.
    await module.init();
    fixtures = await createVideoFixtures(storage, prefix);
  });

  afterAll(async () => {
    // The queue connection closes with the module, so clean up before.
    await obliterateTestQueue(queue);
    await clearTestBucket('videos/');
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'processor_int@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'processor_int',
      nickname: 'processor_int',
      user_id: user.id,
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await obliterateTestQueue(queue);
  });

  /** Inserts a video (in `processing` by default) whose original is `fixture`, and enqueues its job. */
  async function enqueue(
    fixture: VideoFixtureName,
    status = VideoProcessingStatus.PROCESSING,
  ): Promise<{ video: Video; job: Job<ProcessVideoJobData> }> {
    const saved = await dataSource.getRepository(Video).save({
      code: generateVideoCode(),
      channel_id: channel.id,
      title: fixture,
      original_filename: `${fixture}.mp4`,
      content_type: 'video/mp4',
      size_bytes: 1,
      processing_status: status,
      storage_key: fixtures[fixture].key,
    });
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: saved.id });
    const job = await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: video.id },
    );
    return { video, job };
  }

  function settled(videoId: string): Promise<Video> {
    return waitFor(
      () => dataSource.getRepository(Video).findOneByOrFail({ id: videoId }),
      (row) => row.processing_status !== VideoProcessingStatus.PROCESSING,
    );
  }

  it('moves a valid MP4 H.264 + AAC to ready with its metadata and stores the thumbnail', async () => {
    const { video } = await enqueue('mp4H264Aac');

    const row = await settled(video.id);

    expect(row.processing_status).toBe(VideoProcessingStatus.READY);
    expect(row.failure_reason).toBeNull();
    expect(row.duration_seconds).toBeGreaterThan(0);
    expect(row.width).toBe(FIXTURE_WIDTH);
    expect(row.height).toBe(FIXTURE_HEIGHT);
    expect(row.video_codec).toBe('h264');
    expect(row.audio_codec).toBe('aac');
    expect(row.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    const thumbnail = await storage.headObject(row.thumbnail_key!);
    expect(thumbnail).not.toBeNull();
    expect(thumbnail!.contentType).toBe('image/jpeg');
    // removeOnComplete: the completed job is gone from the queue.
    await waitFor(
      () => queue.getJob(video.id),
      (job) => job === undefined,
    );
  });

  it('fails an mpeg4 video with UNSUPPORTED_FORMAT after a single attempt, keeping the original', async () => {
    const { video, job } = await enqueue('mp4Mpeg4');

    const row = await settled(video.id);
    const failedJob = await waitFor(
      () => queue.getJob(job.id!),
      (current) => current?.finishedOn !== undefined,
    );

    expect(row.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(row.failure_reason).toBe(VideoFailureReason.UNSUPPORTED_FORMAT);
    expect(row.thumbnail_key).toBeNull();
    expect(await failedJob!.getState()).toBe('failed');
    expect(failedJob!.attemptsMade).toBe(1);
    expect(await storage.headObject(fixtures.mp4Mpeg4.key)).not.toBeNull();
  });

  it('fails a corrupt file with PROBE_FAILED, keeping the original', async () => {
    const { video } = await enqueue('corrupt');

    const row = await settled(video.id);

    expect(row.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(row.failure_reason).toBe(VideoFailureReason.PROBE_FAILED);
    expect(await storage.headObject(fixtures.corrupt.key)).not.toBeNull();
  });

  it('retries a persistent storage error 3 times and then fails with PROCESSING_ERROR, keeping the original', async () => {
    jest
      .spyOn(storage, 'putObject')
      .mockRejectedValue(new Error('storage unavailable'));
    const { video, job } = await enqueue('mp4H264Aac');

    const row = await settled(video.id);
    const failedJob = await queue.getJob(job.id!);

    expect(row.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(row.failure_reason).toBe(VideoFailureReason.PROCESSING_ERROR);
    expect(failedJob!.attemptsMade).toBe(PROCESS_VIDEO_JOB_OPTIONS.attempts);
    expect(await storage.headObject(fixtures.mp4H264Aac.key)).not.toBeNull();
  });

  it.each([VideoProcessingStatus.DRAFT, VideoProcessingStatus.READY])(
    'ends a job for a %s video without changing the row',
    async (status) => {
      const { video } = await enqueue('mp4H264Aac', status);

      await waitFor(
        () => queue.getJob(video.id),
        (job) => job === undefined,
      );

      const after = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: video.id });
      expect(after).toEqual(video);
      expect(
        await storage.headObject(`videos/${video.id}/thumbnail.jpg`),
      ).toBeNull();
    },
  );
});
