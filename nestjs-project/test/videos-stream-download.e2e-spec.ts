import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import storageConfig from '../src/config/storage.config';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { clearTestBucket } from '../src/test/minio';
import { obliterateTestQueue } from '../src/test/queue';
import {
  Video,
  VideoProcessingStatus,
} from '../src/videos/entities/video.entity';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../src/videos/video-processing.constants';

const PASSWORD = 'password123';
// Deterministic, non-repeating bytes, so a wrong byte range shows up. Below
// UPLOAD_PART_SIZE_BYTES, the upload is a single part.
const ORIGINAL = Buffer.from(
  Array.from({ length: 4096 }, (_, i) => (i * 31 + 7) % 256),
);

jest.setTimeout(30_000);

describe('videos-stream-download', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue<ProcessVideoJobData>;
  let publicHost: string;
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
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    queue = moduleFixture.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    publicHost = new URL(
      moduleFixture.get<{ publicEndpoint: string }>(storageConfig.KEY)
        .publicEndpoint,
    ).host;
  });

  afterAll(async () => {
    await obliterateTestQueue(queue);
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
    await obliterateTestQueue(queue);
    throttlerStorage.storage.clear();
    ownerToken = await registerConfirmAndLogin('owner@example.com');
  });

  async function createDraft(filename = 'clip.mp4'): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename,
        content_type: 'video/mp4',
        size_bytes: ORIGINAL.length,
      })
      .expect(201);
    return res.body.code;
  }

  async function findVideo(code: string): Promise<Video> {
    return dataSource.getRepository(Video).findOneByOrFail({ code });
  }

  /**
   * Pre-registers a video, uploads ORIGINAL through the pre-signed part URL,
   * completes the multipart upload (status `processing`) and then sets
   * `status` directly, as the worker would.
   */
  async function createUploadedVideo(
    status: VideoProcessingStatus,
    filename = 'clip.mp4',
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename,
        content_type: 'video/mp4',
        size_bytes: ORIGINAL.length,
      })
      .expect(201);
    const code: string = res.body.code;
    const [part] = res.body.upload.part_urls as {
      part_number: number;
      url: string;
    }[];
    const put = await fetch(part.url, {
      method: 'PUT',
      body: new Uint8Array(ORIGINAL),
    });
    expect(put.status).toBe(200);
    await request(app.getHttpServer())
      .post(`/videos/${code}/upload/complete`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        parts: [
          { part_number: part.part_number, etag: put.headers.get('etag') },
        ],
      })
      .expect(202);
    await dataSource
      .getRepository(Video)
      .update({ code }, { processing_status: status });
    expect((await findVideo(code)).processing_status).toBe(status);
    return code;
  }

  function stream(code: string): request.Test {
    return request(app.getHttpServer()).get(`/videos/${code}/stream`);
  }

  function download(code: string, token?: string): request.Test {
    const req = request(app.getHttpServer()).get(`/videos/${code}/download`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  // 1. GET /videos/:code/stream

  test('stream-de-video-ready-redireciona-302', async () => {
    const code = await createUploadedVideo(VideoProcessingStatus.READY);

    const res = await stream(code).expect(302);

    expect(new URL(res.headers.location).host).toBe(publicHost);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  test('location-do-stream-atende-range-206', async () => {
    const code = await createUploadedVideo(VideoProcessingStatus.READY);
    const res = await stream(code).expect(302);
    expect(res.headers.location).toBeTruthy();

    const ranged = await fetch(res.headers.location, {
      headers: { Range: 'bytes=0-1023' },
    });

    expect(ranged.status).toBe(206);
    const body = Buffer.from(await ranged.arrayBuffer());
    expect(body).toHaveLength(1024);
    expect(body).toEqual(ORIGINAL.subarray(0, 1024));
  });

  test('stream-fora-de-ready-retorna-404', async () => {
    const draft = await createDraft();
    const draftRes = await stream(draft).expect(404);
    expect(draftRes.body.error).toBe('VIDEO_NOT_FOUND');

    for (const status of [
      VideoProcessingStatus.PROCESSING,
      VideoProcessingStatus.FAILED,
    ]) {
      const code = await createUploadedVideo(status);
      const res = await stream(code).expect(404);
      expect(res.body.error).toBe('VIDEO_NOT_FOUND');
    }
  });

  // 2. GET /videos/:code/download

  test('download-pelo-dono-redireciona-com-attachment', async () => {
    for (const status of [
      VideoProcessingStatus.READY,
      VideoProcessingStatus.PROCESSING,
      VideoProcessingStatus.FAILED,
    ]) {
      const code = await createUploadedVideo(status, 'meu clip.mp4');

      const res = await download(code, ownerToken).expect(302);
      expect(res.headers.location).toBeTruthy();
      expect(res.headers['cache-control']).toBe('no-store');

      const file = await fetch(res.headers.location);
      expect(file.status).toBe(200);
      expect(file.headers.get('content-disposition')).toBe(
        'attachment; filename="meu clip.mp4"',
      );
      expect(Buffer.from(await file.arrayBuffer())).toEqual(ORIGINAL);
    }
  });

  test('download-de-draft-retorna-409', async () => {
    const code = await createDraft();

    const res = await download(code, ownerToken).expect(409);

    expect(res.body.error).toBe('UPLOAD_NOT_COMPLETED');
  });

  test('download-por-outro-canal-403-e-sem-token-401', async () => {
    const code = await createUploadedVideo(VideoProcessingStatus.READY);
    const otherToken = await registerConfirmAndLogin('other@example.com');

    const denied = await download(code, otherToken).expect(403);
    expect(denied.body.error).toBe('VIDEO_ACCESS_DENIED');

    await download(code).expect(401);
  });
});
