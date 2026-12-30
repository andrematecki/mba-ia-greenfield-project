import { randomUUID } from 'crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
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
import { generateVideoCode } from './video-code.util';
import { VideoFailureReason } from './video-failure-reason';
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

describe('VideosService.markReady / markFailed (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let channel: Channel;

  const METADATA = {
    durationSeconds: 3.02,
    width: 640,
    height: 360,
    videoCodec: 'h264',
    audioCodec: 'aac',
    thumbnailKey: 'videos/some-id/thumbnail.jpg',
  };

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
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'videos_status_int@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'videos_status_int',
      nickname: 'videos_status_int',
      user_id: user.id,
    });
  });

  async function insertVideo(
    status: VideoProcessingStatus,
    failureReason: string | null = null,
  ): Promise<Video> {
    const saved = await dataSource.getRepository(Video).save({
      code: generateVideoCode(),
      channel_id: channel.id,
      title: 'clip',
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      processing_status: status,
      failure_reason: failureReason,
      storage_key: 'videos/x/original.mp4',
    });
    return dataSource.getRepository(Video).findOneByOrFail({ id: saved.id });
  }

  async function reload(video: Video): Promise<Video> {
    return dataSource.getRepository(Video).findOneByOrFail({ id: video.id });
  }

  it('markReady writes the metadata and ready in one update for a video in processing', async () => {
    const video = await insertVideo(VideoProcessingStatus.PROCESSING);

    const changed = await service.markReady(video.id, METADATA);

    expect(changed).toBe(true);
    const row = await reload(video);
    expect(row).toMatchObject({
      processing_status: VideoProcessingStatus.READY,
      duration_seconds: METADATA.durationSeconds,
      width: METADATA.width,
      height: METADATA.height,
      video_codec: METADATA.videoCodec,
      audio_codec: METADATA.audioCodec,
      thumbnail_key: METADATA.thumbnailKey,
      failure_reason: null,
    });
  });

  it.each([
    VideoProcessingStatus.DRAFT,
    VideoProcessingStatus.READY,
    VideoProcessingStatus.FAILED,
  ])('markReady leaves a %s video untouched', async (status) => {
    const video = await insertVideo(status);

    const changed = await service.markReady(video.id, METADATA);

    expect(changed).toBe(false);
    expect(await reload(video)).toEqual(video);
  });

  it('markFailed writes failed and the reason for a video in processing', async () => {
    const video = await insertVideo(VideoProcessingStatus.PROCESSING);

    const changed = await service.markFailed(
      video.id,
      VideoFailureReason.UNSUPPORTED_FORMAT,
    );

    expect(changed).toBe(true);
    const row = await reload(video);
    expect(row.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(row.failure_reason).toBe(VideoFailureReason.UNSUPPORTED_FORMAT);
  });

  it('markFailed does not overwrite the reason of a video already failed', async () => {
    const video = await insertVideo(
      VideoProcessingStatus.FAILED,
      VideoFailureReason.UNSUPPORTED_FORMAT,
    );

    const changed = await service.markFailed(
      video.id,
      VideoFailureReason.PROCESSING_ERROR,
    );

    expect(changed).toBe(false);
    expect(await reload(video)).toEqual(video);
  });

  it.each([VideoProcessingStatus.DRAFT, VideoProcessingStatus.READY])(
    'markFailed leaves a %s video untouched',
    async (status) => {
      const video = await insertVideo(status);

      const changed = await service.markFailed(
        video.id,
        VideoFailureReason.PROCESSING_ERROR,
      );

      expect(changed).toBe(false);
      expect(await reload(video)).toEqual(video);
    },
  );
});

describe('VideosService.getPublicVideo (integration)', () => {
  // Minimal JPEG header bytes: MinIO only stores them, nothing decodes them.
  const THUMBNAIL = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9,
  ]);
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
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
    storage = module.get(StorageService);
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
      .save({ email: 'videos_public_int@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'videos_public_int',
      nickname: 'videos_public_int',
      user_id: user.id,
    });
  });

  async function insertVideo(status: VideoProcessingStatus): Promise<Video> {
    const id = randomUUID();
    const thumbnailKey = `videos/${id}/thumbnail.jpg`;
    await dataSource.getRepository(Video).insert({
      id,
      code: generateVideoCode(),
      channel_id: channel.id,
      title: 'clip',
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      processing_status: status,
      storage_key: `videos/${id}/original.mp4`,
      thumbnail_key: thumbnailKey,
      duration_seconds: 3.02,
      width: 640,
      height: 360,
      video_codec: 'h264',
      audio_codec: 'aac',
    });
    await storage.putObject(thumbnailKey, THUMBNAIL, 'image/jpeg');
    return dataSource.getRepository(Video).findOneByOrFail({ id });
  }

  it('returns a thumbnail_url that serves the JPEG from the storage', async () => {
    const video = await insertVideo(VideoProcessingStatus.READY);

    const result = await service.getPublicVideo(video.code);

    expect(result).toEqual({
      code: video.code,
      title: 'clip',
      duration_seconds: 3.02,
      width: 640,
      height: 360,
      thumbnail_url: expect.any(String),
      created_at: video.created_at.toISOString(),
    });
    const res = await fetch(result.thumbnail_url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(THUMBNAIL);
  });

  it('raises VIDEO_NOT_FOUND for a stored video that is not ready', async () => {
    const video = await insertVideo(VideoProcessingStatus.PROCESSING);

    await expect(service.getPublicVideo(video.code)).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
  });
});

describe('VideosService.getStreamUrl / getDownloadUrl (integration)', () => {
  // Deterministic, non-repeating bytes, so a wrong byte range shows up.
  const ORIGINAL = Buffer.from(
    Array.from({ length: 4096 }, (_, i) => (i * 31 + 7) % 256),
  );
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let owner: User;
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
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
  });

  afterAll(async () => {
    await clearTestBucket('videos/');
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await clearTestBucket('videos/');
    owner = await dataSource
      .getRepository(User)
      .save({ email: 'videos_stream_int@example.com', password: 'hashed' });
    channel = await dataSource.getRepository(Channel).save({
      name: 'videos_stream_int',
      nickname: 'videos_stream_int',
      user_id: owner.id,
    });
  });

  async function insertVideo(status: VideoProcessingStatus): Promise<Video> {
    const id = randomUUID();
    const storageKey = `videos/${id}/original.mp4`;
    await dataSource.getRepository(Video).insert({
      id,
      code: generateVideoCode(),
      channel_id: channel.id,
      title: 'clip',
      original_filename: 'meu "clip".mp4',
      content_type: 'video/mp4',
      size_bytes: ORIGINAL.length,
      processing_status: status,
      storage_key: storageKey,
    });
    await storage.putObject(storageKey, ORIGINAL, 'video/mp4');
    return dataSource.getRepository(Video).findOneByOrFail({ id });
  }

  it('returns a stream URL on which the storage serves Range requests with 206', async () => {
    const video = await insertVideo(VideoProcessingStatus.READY);

    const url = await service.getStreamUrl(video.code);

    const res = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(
      `bytes 0-1023/${ORIGINAL.length}`,
    );
    expect(Buffer.from(await res.arrayBuffer())).toEqual(
      ORIGINAL.subarray(0, 1024),
    );
  });

  it('returns a download URL that the storage serves as an attachment', async () => {
    const video = await insertVideo(VideoProcessingStatus.READY);

    const url = await service.getDownloadUrl(video.code, owner.id);

    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="meu \\"clip\\".mp4"',
    );
    expect(Buffer.from(await res.arrayBuffer())).toEqual(ORIGINAL);
  });
});
