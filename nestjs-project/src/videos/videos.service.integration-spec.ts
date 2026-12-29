import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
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
import { clearTestBucket } from '../test/minio';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from './entities/video.entity';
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
