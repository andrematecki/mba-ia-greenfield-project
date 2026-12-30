import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import storageConfig from '../src/config/storage.config';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { clearTestBucket } from '../src/test/minio';
import {
  Video,
  VideoProcessingStatus,
} from '../src/videos/entities/video.entity';

const PASSWORD = 'password123';
// Minimal JPEG header bytes: MinIO only stores them, nothing decodes them.
const THUMBNAIL = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

// The expiration scenario waits VIDEO_URL_TTL_SECONDS + 1 s on the real storage.
jest.setTimeout(30_000);

describe('videos-public', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let urlTtlSeconds: number;
  let ownerToken: string;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    urlTtlSeconds = moduleFixture.get<{ videoUrlTtlSeconds: number }>(
      storageConfig.KEY,
    ).videoUrlTtlSeconds;
  });

  afterAll(async () => {
    await clearTestBucket('videos/');
    await app.close();
  });

  async function registerConfirmAndLogin(email: string): Promise<string> {
    const authService = app.get(AuthService);
    const mailService = (authService as any).mailService;
    let token = '';
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce(async (_e: string, _n: string, t: string) => {
        token = t;
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token })
      .expect(204);
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return res.body.access_token;
  }

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await clearTestBucket('videos/');
    throttlerStorage.storage.clear();
    ownerToken = await registerConfirmAndLogin('owner@example.com');
  });

  async function createDraft(filename = 'clip.mp4'): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ filename, content_type: 'video/mp4', size_bytes: 1024 })
      .expect(201);
    return res.body.code;
  }

  async function setStatus(
    code: string,
    status: VideoProcessingStatus,
  ): Promise<void> {
    await dataSource
      .getRepository(Video)
      .update({ code }, { processing_status: status });
  }

  /** Moves a pre-registered video to `ready`, as the worker would. */
  async function makeReady(code: string): Promise<void> {
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ code });
    const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
    await storage.putObject(thumbnailKey, THUMBNAIL, 'image/jpeg');
    await dataSource.getRepository(Video).update(
      { id: video.id },
      {
        processing_status: VideoProcessingStatus.READY,
        upload_id: null,
        duration_seconds: 3.02,
        width: 640,
        height: 360,
        video_codec: 'h264',
        audio_codec: 'aac',
        thumbnail_key: thumbnailKey,
      },
    );
  }

  async function createReadyVideo(filename = 'clip.mp4'): Promise<string> {
    const code = await createDraft(filename);
    await makeReady(code);
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ code });
    expect(video.processing_status).toBe(VideoProcessingStatus.READY);
    expect(await storage.headObject(video.thumbnail_key!)).not.toBeNull();
    return code;
  }

  function getVideo(code: string, token?: string): request.Test {
    const req = request(app.getHttpServer()).get(`/videos/${code}`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  // 1. GET /videos/:code — representação pública de vídeo ready

  test('video-ready-anonimo-retorna-200', async () => {
    const code = await createReadyVideo();

    const res = await getVideo(code).expect(200);

    expect(res.body).toEqual({
      code,
      title: 'clip',
      duration_seconds: 3.02,
      width: 640,
      height: 360,
      thumbnail_url: expect.any(String),
      created_at: expect.any(String),
    });
    expect(new Date(res.body.created_at).toISOString()).toBe(
      res.body.created_at,
    );
    for (const field of ['id', 'storage_key', 'upload_id', 'channel_id']) {
      expect(res.body).not.toHaveProperty(field);
    }
  });

  test('thumbnail-url-serve-jpeg-e-expira', async () => {
    const code = await createReadyVideo();
    const res = await getVideo(code).expect(200);
    const thumbnailUrl: string = res.body.thumbnail_url;

    const fresh = await fetch(thumbnailUrl);
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get('content-type')).toBe('image/jpeg');

    await new Promise((resolve) =>
      setTimeout(resolve, (urlTtlSeconds + 1) * 1000),
    );
    const expired = await fetch(thumbnailUrl);
    expect(expired.status).toBe(403);
  });

  test('codes-distintos-devolvem-o-proprio-video', async () => {
    const code1 = await createReadyVideo('first.mp4');
    const code2 = await createReadyVideo('second.mp4');
    expect(code1).not.toBe(code2);

    const res1 = await getVideo(code1).expect(200);
    const res2 = await getVideo(code2).expect(200);

    expect(res1.body).toMatchObject({ code: code1, title: 'first' });
    expect(res2.body).toMatchObject({ code: code2, title: 'second' });
  });

  // 2. GET /videos/:code — não visível

  test('status-diferente-de-ready-retorna-404-ate-para-o-dono', async () => {
    const code = await createDraft();

    const draft = await getVideo(code, ownerToken).expect(404);
    expect(draft.body.error).toBe('VIDEO_NOT_FOUND');

    for (const status of [
      VideoProcessingStatus.PROCESSING,
      VideoProcessingStatus.FAILED,
    ]) {
      await setStatus(code, status);
      const anonymous = await getVideo(code).expect(404);
      const owner = await getVideo(code, ownerToken).expect(404);
      expect(anonymous.body.error).toBe('VIDEO_NOT_FOUND');
      expect(owner.body.error).toBe('VIDEO_NOT_FOUND');
    }
  });

  test('codigo-inexistente-ou-invalido-retorna-404', async () => {
    const unknown = await getVideo('AAAAAAAAAAA').expect(404);
    expect(unknown.body.error).toBe('VIDEO_NOT_FOUND');

    const invalid = await getVideo('x').expect(404);
    expect(invalid.body.error).toBe('VIDEO_NOT_FOUND');
  });
});
