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
import uploadConfig from '../src/config/upload.config';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { clearTestBucket } from '../src/test/minio';
import { obliterateTestQueue } from '../src/test/queue';
import {
  Video,
  VideoProcessingStatus,
} from '../src/videos/entities/video.entity';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../src/videos/video-processing.constants';

const MIB = 1024 * 1024;
// 5 MiB (the S3 minimum for non-final parts) instead of the 64 MiB from .env
// keeps the uploaded parts light.
const PART_SIZE = 5 * MIB;
const PASSWORD = 'password123';

type Part = { part_number: number; etag: string };

// Scenarios upload 5 MiB parts to MinIO; the default 5 s is too tight.
jest.setTimeout(30_000);

describe('POST /videos/:code/upload/complete (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let storage: StorageService;
  let queue: Queue<ProcessVideoJobData>;
  let ownerToken: string;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(uploadConfig.KEY)
      .useValue({
        maxBytes: 100 * MIB,
        partSizeBytes: PART_SIZE,
        urlTtlSeconds: 600,
      })
      .compile();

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
    storage = moduleFixture.get(StorageService);
    queue = moduleFixture.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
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

  async function createDraft(sizeBytes: number): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: sizeBytes,
      })
      .expect(201);
    return res.body.code;
  }

  /**
   * Pre-registers a draft declaring `declaredBytes` and uploads `sentBytes`
   * split in parts of PART_SIZE, returning the parts with their ETags.
   */
  async function uploadVideo(
    declaredBytes: number,
    sentBytes = declaredBytes,
  ): Promise<{ code: string; video: Video; parts: Part[] }> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: declaredBytes,
      })
      .expect(201);
    const parts: Part[] = [];
    for (const { part_number, url } of res.body.upload.part_urls as {
      part_number: number;
      url: string;
    }[]) {
      const offset = (part_number - 1) * PART_SIZE;
      const length = Math.min(PART_SIZE, sentBytes - offset);
      const put = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(Buffer.alloc(length, 1)),
      });
      expect(put.status).toBe(200);
      const etag = put.headers.get('etag');
      expect(etag).toBeTruthy();
      parts.push({ part_number, etag: etag! });
    }
    return {
      code: res.body.code,
      video: await findVideo(res.body.code),
      parts,
    };
  }

  async function findVideo(code: string): Promise<Video> {
    return dataSource.getRepository(Video).findOneByOrFail({ code });
  }

  function complete(code: string, body: object, token?: string): request.Test {
    const req = request(app.getHttpServer())
      .post(`/videos/${code}/upload/complete`)
      .send(body);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  // 1. Conclusão do upload e publicação do job

  test('conclusao-retorna-202-e-publica-job', async () => {
    const { code, video, parts } = await uploadVideo(PART_SIZE + 1);

    const res = await complete(code, { parts }, ownerToken).expect(202);

    expect(res.body).toEqual({ code, processing_status: 'processing' });
    const row = await findVideo(code);
    expect(row.processing_status).toBe(VideoProcessingStatus.PROCESSING);
    expect(row.upload_id).toBeNull();
    const job = await queue.getJob(video.id);
    expect(job).toBeDefined();
    expect(job!.name).toBe(PROCESS_VIDEO_JOB);
    expect(job!.data).toEqual({ videoId: video.id });
  });

  test('repeticao-em-processing-e-idempotente', async () => {
    const { code, video, parts } = await uploadVideo(PART_SIZE);
    await complete(code, { parts }, ownerToken).expect(202);

    const res = await complete(code, { parts }, ownerToken).expect(202);

    expect(res.body.processing_status).toBe('processing');
    const waiting = await queue.getWaiting();
    expect(waiting).toHaveLength(1);
    expect(waiting[0].id).toBe(video.id);
    expect(await queue.getWaitingCount()).toBe(1);
  });

  test('conclusao-interrompida-e-reconciliada', async () => {
    const { code, video, parts } = await uploadVideo(PART_SIZE);
    await storage.completeMultipartUpload(
      video.storage_key,
      video.upload_id!,
      parts.map((p) => ({ partNumber: p.part_number, etag: p.etag })),
    );
    expect(await storage.headObject(video.storage_key)).not.toBeNull();
    expect((await findVideo(code)).processing_status).toBe(
      VideoProcessingStatus.DRAFT,
    );

    const res = await complete(code, { parts }, ownerToken).expect(202);

    expect(res.body.processing_status).toBe('processing');
    const row = await findVideo(code);
    expect(row.processing_status).toBe(VideoProcessingStatus.PROCESSING);
    expect(row.upload_id).toBeNull();
    const job = await queue.getJob(video.id);
    expect(job?.name).toBe(PROCESS_VIDEO_JOB);
  });

  // 2. Falhas de conclusão

  test('lista-sem-uma-parte-retorna-422-incompleto', async () => {
    const { code, video, parts } = await uploadVideo(PART_SIZE + 1);
    expect(parts).toHaveLength(2);

    const res = await complete(
      code,
      { parts: parts.slice(0, 1) },
      ownerToken,
    ).expect(422);

    expect(res.body.error).toBe('UPLOAD_INCOMPLETE');
    expect((await findVideo(code)).processing_status).toBe(
      VideoProcessingStatus.DRAFT,
    );
    expect(await queue.getJob(video.id)).toBeUndefined();
  });

  test('tamanho-divergente-retorna-422-e-marca-failed', async () => {
    const { code, video, parts } = await uploadVideo(PART_SIZE, PART_SIZE - 1);

    const res = await complete(code, { parts }, ownerToken).expect(422);

    expect(res.body.error).toBe('UPLOAD_SIZE_MISMATCH');
    const row = await findVideo(code);
    expect(row.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(row.failure_reason).toBe('SIZE_MISMATCH');
    expect(await storage.headObject(video.storage_key)).toBeNull();
    expect(await queue.getJob(video.id)).toBeUndefined();
  });

  test('video-ready-ou-failed-retorna-409', async () => {
    const parts = [{ part_number: 1, etag: '"etag"' }];
    for (const status of [
      VideoProcessingStatus.READY,
      VideoProcessingStatus.FAILED,
    ]) {
      const code = await createDraft(PART_SIZE);
      await dataSource
        .getRepository(Video)
        .update({ code }, { processing_status: status, upload_id: null });

      const res = await complete(code, { parts }, ownerToken).expect(409);

      expect(res.body.error).toBe('UPLOAD_ALREADY_COMPLETED');
    }
  });

  // 3. Validação de schema e acesso

  test('parts-vazio-retorna-400', async () => {
    const code = await createDraft(PART_SIZE);

    const res = await complete(code, { parts: [] }, ownerToken).expect(400);

    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  test('outro-canal-retorna-403-e-sem-token-401', async () => {
    const code = await createDraft(PART_SIZE);
    const otherToken = await registerConfirmAndLogin('other@example.com');
    const body = { parts: [{ part_number: 1, etag: '"etag"' }] };

    const forbidden = await complete(code, body, otherToken).expect(403);
    expect(forbidden.body.error).toBe('VIDEO_ACCESS_DENIED');

    await complete(code, body).expect(401);

    expect((await findVideo(code)).processing_status).toBe(
      VideoProcessingStatus.DRAFT,
    );
  });
});
