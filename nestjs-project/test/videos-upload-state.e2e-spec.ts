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
import uploadConfig from '../src/config/upload.config';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { clearTestBucket } from '../src/test/minio';
import {
  Video,
  VideoProcessingStatus,
} from '../src/videos/entities/video.entity';

const MIB = 1024 * 1024;
// 5 MiB (the S3 minimum for non-final parts) instead of the 64 MiB from .env
// keeps the uploaded part light.
const PART_SIZE = 5 * MIB;
const PASSWORD = 'password123';

// One scenario uploads a 5 MiB part to MinIO; the default 5 s is too tight.
jest.setTimeout(30_000);

describe('GET /videos/:code/upload (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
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

  async function createDraft(): Promise<request.Response> {
    return request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: 2 * PART_SIZE + 1,
      })
      .expect(201);
  }

  function getUploadState(code: string, token?: string): request.Test {
    const req = request(app.getHttpServer()).get(`/videos/${code}/upload`);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  // 1. estado para retomada pelo dono

  test('retomada-lista-parte-enviada-e-urls-das-faltantes', async () => {
    const created = await createDraft();
    expect(created.body.upload.part_count).toBe(3);

    const put = await fetch(created.body.upload.part_urls[0].url, {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(PART_SIZE, 1)),
    });
    expect(put.status).toBe(200);
    const etag = put.headers.get('etag');
    expect(etag).toBeTruthy();

    const res = await getUploadState(created.body.code, ownerToken).expect(200);

    expect(res.body.processing_status).toBe('draft');
    const { upload } = res.body;
    expect(upload.uploaded_parts).toEqual([
      { part_number: 1, etag, size_bytes: PART_SIZE },
    ]);
    expect(upload.part_urls).toHaveLength(2);
    expect(
      upload.part_urls.map((p: { part_number: number }) => p.part_number),
    ).toEqual([2, 3]);
    expect(upload.part_size_bytes).toBe(PART_SIZE);
    expect(upload.part_count).toBe(3);
    expect(new Date(upload.expires_at).toISOString()).toBe(upload.expires_at);
    expect(Date.parse(upload.expires_at)).toBeGreaterThan(Date.now());
  });

  test('video-em-processing-retorna-upload-null', async () => {
    const created = await createDraft();
    const result = await dataSource.getRepository(Video).update(
      { code: created.body.code },
      {
        processing_status: VideoProcessingStatus.PROCESSING,
        upload_id: null,
      },
    );
    expect(result.affected).toBe(1);

    const res = await getUploadState(created.body.code, ownerToken).expect(200);

    expect(res.body.processing_status).toBe('processing');
    expect(res.body.upload).toBeNull();
  });

  // 2. acesso e identificador

  test('usuario-de-outro-canal-retorna-403', async () => {
    const created = await createDraft();
    const otherToken = await registerConfirmAndLogin('other@example.com');

    const res = await getUploadState(created.body.code, otherToken).expect(403);

    expect(res.body.error).toBe('VIDEO_ACCESS_DENIED');
  });

  test('codigo-inexistente-ou-invalido-retorna-404', async () => {
    const unknown = await getUploadState('AAAAAAAAAAA', ownerToken).expect(404);
    expect(unknown.body.error).toBe('VIDEO_NOT_FOUND');

    const invalid = await getUploadState('curto', ownerToken).expect(404);
    expect(invalid.body.error).toBe('VIDEO_NOT_FOUND');
  });

  test('sem-access-token-retorna-401', async () => {
    const created = await createDraft();

    await getUploadState(created.body.code).expect(401);
  });
});
