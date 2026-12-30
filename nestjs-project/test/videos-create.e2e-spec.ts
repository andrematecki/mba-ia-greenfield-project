import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { Channel } from '../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import uploadConfig from '../src/config/upload.config';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { clearTestBucket } from '../src/test/minio';
import { User } from '../src/users/entities/user.entity';
import { Video } from '../src/videos/entities/video.entity';

const MIB = 1024 * 1024;
const VALID_BODY = {
  filename: 'clip.mp4',
  content_type: 'video/mp4',
  size_bytes: 20971520,
};

// One scenario uploads a 5 MiB part to MinIO; the default 5 s is too tight.
jest.setTimeout(30_000);

describe('POST /videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  const email = 'uploader@example.com';
  const password = 'password123';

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
  });

  afterAll(async () => {
    await clearTestBucket('videos/');
    await app.close();
  });

  async function registerConfirmAndLogin(): Promise<string> {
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
      .send({ email, password })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token })
      .expect(204);
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return res.body.access_token;
  }

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await clearTestBucket('videos/');
    throttlerStorage.storage.clear();
    accessToken = await registerConfirmAndLogin();
  });

  function postVideo(body: object) {
    return request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body);
  }

  async function videoCount(): Promise<number> {
    return dataSource.getRepository(Video).count();
  }

  // 1. pré-cadastro + início do multipart

  test('pre-cadastro-retorna-201-com-part-urls', async () => {
    const res = await postVideo(VALID_BODY).expect(201);

    expect(res.body.code).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(res.body.title).toBe('clip');
    expect(res.body.processing_status).toBe('draft');
    const { upload } = res.body;
    expect(upload.part_count).toBe(
      Math.ceil(20971520 / upload.part_size_bytes),
    );
    expect(upload.part_urls).toHaveLength(upload.part_count);
    upload.part_urls.forEach(
      (part: { part_number: number; url: string }, i: number) => {
        expect(part.part_number).toBe(i + 1);
        expect(typeof part.url).toBe('string');
      },
    );
    expect(new Date(upload.expires_at).toISOString()).toBe(upload.expires_at);
    expect(Date.parse(upload.expires_at)).toBeGreaterThan(Date.now());
    expect(res.body).not.toHaveProperty('id');
    expect(res.body).not.toHaveProperty('storage_key');
    expect(res.body).not.toHaveProperty('upload_id');
  });

  test('pre-cadastro-persiste-draft-no-canal-do-usuario', async () => {
    const res = await postVideo(VALID_BODY).expect(201);

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ code: res.body.code });
    const user = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email });
    const channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: user.id });
    expect(row.processing_status).toBe('draft');
    expect(row.upload_id).not.toBeNull();
    expect(row.storage_key).toBe(`videos/${row.id}/original.mp4`);
    expect(row.channel_id).toBe(channel.id);
  });

  test('part-url-aceita-put-e-devolve-etag', async () => {
    const res = await postVideo(VALID_BODY).expect(201);

    const put = await fetch(res.body.upload.part_urls[0].url, {
      method: 'PUT',
      body: new Uint8Array(Buffer.alloc(5 * MIB, 1)),
    });
    expect(put.status).toBe(200);
    expect(put.headers.get('etag')).toBeTruthy();
  });

  // 2. regras de domínio (formato e tamanho)

  test('mime-fora-da-lista-retorna-422', async () => {
    const res = await postVideo({
      ...VALID_BODY,
      content_type: 'video/x-msvideo',
    }).expect(422);

    expect(res.body.error).toBe('UNSUPPORTED_VIDEO_FORMAT');
    expect(await videoCount()).toBe(0);
  });

  test('extensao-incoerente-com-mime-retorna-422', async () => {
    const res = await postVideo({
      ...VALID_BODY,
      content_type: 'video/webm',
    }).expect(422);

    expect(res.body.error).toBe('UNSUPPORTED_VIDEO_FORMAT');
    expect(await videoCount()).toBe(0);
  });

  test('tamanho-acima-do-limite-retorna-422', async () => {
    const { maxBytes } = app.get(uploadConfig.KEY);
    const res = await postVideo({
      ...VALID_BODY,
      size_bytes: maxBytes + 1,
    }).expect(422);

    expect(res.body.error).toBe('UPLOAD_TOO_LARGE');
    expect(await videoCount()).toBe(0);
  });

  // 3. validação de schema e autenticação

  test('body-sem-size-bytes-retorna-400', async () => {
    const res = await postVideo({
      filename: 'clip.mp4',
      content_type: 'video/mp4',
    }).expect(400);

    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  test('sem-access-token-retorna-401', async () => {
    await request(app.getHttpServer())
      .post('/videos')
      .send(VALID_BODY)
      .expect(401);

    expect(await videoCount()).toBe(0);
  });
});
