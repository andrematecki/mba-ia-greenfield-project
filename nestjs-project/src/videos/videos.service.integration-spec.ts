import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { QueueModule } from '../queue/queue.module';
import { StorageService } from '../storage/storage.service';
import { clearTestBucket } from '../test/minio';
import { obliterateTestQueue } from '../test/queue';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './video-processing.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const MIB = 1024 * 1024;

// A 5 MiB part is uploaded to MinIO; the default 5 s is too tight.
jest.setTimeout(30_000);

describe('VideosService.createDraft (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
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
        VideosModule,
      ],
    }).compile();
    service = module.get(VideosService);
    dataSource = module.get(DataSource);
  });

  afterAll(async () => {
    await clearTestBucket('videos/');
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await clearTestBucket('videos/');
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'videos_int@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'videos_int',
      nickname: 'videos_int',
      user_id: user.id,
    });
  });

  it('persists a draft with upload_id and storage_key in the user channel', async () => {
    const res = await service.createDraft(channel.user_id, {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 20 * MIB,
    });

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ code: res.code });
    expect(row.processing_status).toBe(VideoProcessingStatus.DRAFT);
    expect(row.upload_id).toBeTruthy();
    expect(row.storage_key).toBe(`videos/${row.id}/original.mp4`);
    expect(row.channel_id).toBe(channel.id);
    expect(row.size_bytes).toBe(20 * MIB);
    expect(row.original_filename).toBe('clip.mp4');
    expect(row.title).toBe('clip');
  });

  it('returns part URLs that accept a PUT and answer with an ETag', async () => {
    const res = await service.createDraft(channel.user_id, {
      filename: 'clip.webm',
      content_type: 'video/webm',
      size_bytes: 20 * MIB,
    });

    const put = await fetch(res.upload.part_urls[0].url, {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(5 * MIB, 1)),
    });
    expect(put.status).toBe(200);
    expect(put.headers.get('etag')).toBeTruthy();
  });
});

describe('VideosService.getUploadState (integration)', () => {
  // 5 MiB (the S3 minimum for non-final parts) instead of the 64 MiB from
  // .env keeps the uploaded part light.
  const PART_SIZE = 5 * MIB;
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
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
        VideosModule,
      ],
    })
      .overrideProvider(uploadConfig.KEY)
      .useValue({
        maxBytes: 100 * MIB,
        partSizeBytes: PART_SIZE,
        urlTtlSeconds: 600,
      })
      .compile();
    service = module.get(VideosService);
    dataSource = module.get(DataSource);
  });

  afterAll(async () => {
    await clearTestBucket('videos/');
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await clearTestBucket('videos/');
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'videos_state_int@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'videos_state_int',
      nickname: 'videos_state_int',
      user_id: user.id,
    });
  });

  it('lists the uploaded part 1 of 3 and presigns only parts 2 and 3', async () => {
    const created = await service.createDraft(channel.user_id, {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 2 * PART_SIZE + 1,
    });
    const put = await fetch(created.upload.part_urls[0].url, {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(PART_SIZE, 1)),
    });
    expect(put.status).toBe(200);

    const state = await service.getUploadState(created.code, channel.user_id);

    expect(state.processing_status).toBe(VideoProcessingStatus.DRAFT);
    expect(state.upload).not.toBeNull();
    expect(state.upload!.part_count).toBe(3);
    expect(state.upload!.uploaded_parts).toEqual([
      {
        part_number: 1,
        etag: put.headers.get('etag'),
        size_bytes: PART_SIZE,
      },
    ]);
    expect(state.upload!.part_urls.map((p) => p.part_number)).toEqual([2, 3]);
  });
});

describe('VideosService.completeUpload (integration)', () => {
  // A single 5 MiB part: the last part may be any size, so one part keeps the
  // upload light while still assembling a real object in MinIO.
  const PART_SIZE = 5 * MIB;
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let queue: Queue<ProcessVideoJobData>;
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
        VideosModule,
      ],
    })
      .overrideProvider(uploadConfig.KEY)
      .useValue({
        maxBytes: 100 * MIB,
        partSizeBytes: PART_SIZE,
        urlTtlSeconds: 600,
      })
      .compile();
    service = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await obliterateTestQueue(queue);
    await clearTestBucket('videos/');
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await clearTestBucket('videos/');
    await obliterateTestQueue(queue);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'videos_complete_int@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'videos_complete_int',
      nickname: 'videos_complete_int',
      user_id: user.id,
    });
  });

  /** Pre-registers a draft of `declaredBytes` and uploads `sentBytes` as part 1. */
  async function uploadSinglePart(
    declaredBytes: number,
    sentBytes = declaredBytes,
  ): Promise<{ code: string; video: Video; etag: string }> {
    const created = await service.createDraft(channel.user_id, {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: declaredBytes,
    });
    const put = await fetch(created.upload.part_urls[0].url, {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(sentBytes, 1)),
    });
    expect(put.status).toBe(200);
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ code: created.code });
    return { code: created.code, video, etag: put.headers.get('etag')! };
  }

  it('publishes a process-video job with jobId = videoId after moving to processing', async () => {
    const { code, video, etag } = await uploadSinglePart(PART_SIZE);

    await service.completeUpload(code, channel.user_id, {
      parts: [{ part_number: 1, etag }],
    });

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(row.processing_status).toBe(VideoProcessingStatus.PROCESSING);
    expect(row.upload_id).toBeNull();
    const job = await queue.getJob(video.id);
    expect(job).toBeDefined();
    expect(job!.name).toBe(PROCESS_VIDEO_JOB);
    expect(job!.data).toEqual({ videoId: video.id });
    expect(await storage.headObject(video.storage_key)).toEqual(
      expect.objectContaining({ sizeBytes: PART_SIZE }),
    );
  });

  it('recovers via HeadObject when the multipart was already completed in the storage', async () => {
    const { code, video, etag } = await uploadSinglePart(PART_SIZE);
    const parts = [{ partNumber: 1, etag }];
    await storage.completeMultipartUpload(
      video.storage_key,
      video.upload_id!,
      parts,
    );

    await service.completeUpload(code, channel.user_id, {
      parts: [{ part_number: 1, etag }],
    });

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(row.processing_status).toBe(VideoProcessingStatus.PROCESSING);
    expect(await queue.getJob(video.id)).toBeDefined();
  });

  it('removes the object and marks the video failed when the size differs', async () => {
    const { code, video, etag } = await uploadSinglePart(
      PART_SIZE,
      PART_SIZE - 1,
    );

    await expect(
      service.completeUpload(code, channel.user_id, {
        parts: [{ part_number: 1, etag }],
      }),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_MISMATCH' });

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: video.id });
    expect(row.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(row.failure_reason).toBe('SIZE_MISMATCH');
    expect(await storage.headObject(video.storage_key)).toBeNull();
    expect(await queue.getJob(video.id)).toBeUndefined();
  });
});
