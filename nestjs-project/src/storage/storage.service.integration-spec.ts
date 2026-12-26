import { randomUUID } from 'crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { clearTestBucket } from '../test/minio';
import {
  StorageInvalidPartsError,
  StorageNoSuchUploadError,
} from './storage.errors';
import { videoOriginalKey } from './storage.keys';
import { StorageModule } from './storage.module';
import { StorageService, type CompletedPart } from './storage.service';

const MIB = 1024 * 1024;
const FIRST_PART_SIZE = 5 * MIB; // S3 minimum for every part but the last
const LAST_PART_SIZE = 1024;
const TTL_SECONDS = 60;

// Multipart tests upload a 5 MiB part to MinIO; the default 5 s is too tight.
jest.setTimeout(30_000);

async function buildStorage(
  overrides: Partial<ConfigType<typeof storageConfig>> = {},
): Promise<TestingModule> {
  return Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      StorageModule,
    ],
  })
    .overrideProvider(storageConfig.KEY)
    .useValue({ ...storageConfig(), ...overrides })
    .compile();
}

async function putPart(url: string, body: Buffer): Promise<string> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
  expect(res.status).toBe(200);
  const etag = res.headers.get('etag');
  expect(etag).toBeTruthy();
  return etag as string;
}

describe('StorageService (integration)', () => {
  let module: TestingModule;
  let storage: StorageService;

  beforeAll(async () => {
    await clearTestBucket();
    module = await buildStorage();
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await clearTestBucket();
    await module.close();
  });

  function newKey(): string {
    return videoOriginalKey(randomUUID(), 'mp4');
  }

  async function uploadTwoParts(key: string): Promise<{
    uploadId: string;
    parts: CompletedPart[];
  }> {
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [first, last] = await storage.presignUploadParts(
      key,
      uploadId,
      [1, 2],
      TTL_SECONDS,
    );
    const parts = [
      {
        partNumber: first.partNumber,
        etag: await putPart(first.url, Buffer.alloc(FIRST_PART_SIZE, 1)),
      },
      {
        partNumber: last.partNumber,
        etag: await putPart(last.url, Buffer.alloc(LAST_PART_SIZE, 2)),
      },
    ];
    return { uploadId, parts };
  }

  describe('presignUploadParts', () => {
    it('signs part URLs with the public endpoint and without checksum parameters', async () => {
      const publicEndpoint = 'http://storage.public.test:9000';
      const publicModule = await buildStorage({ publicEndpoint });
      const publicStorage = publicModule.get(StorageService);

      const key = newKey();
      const uploadId = await publicStorage.createMultipartUpload(
        key,
        'video/mp4',
      );
      const urls = await publicStorage.presignUploadParts(
        key,
        uploadId,
        [1, 2, 3],
        TTL_SECONDS,
      );

      expect(urls.map((u) => u.partNumber)).toEqual([1, 2, 3]);
      for (const { url } of urls) {
        const parsed = new URL(url);
        expect(parsed.host).toBe(new URL(publicEndpoint).host);
        const params = [...parsed.searchParams.keys()].map((p) =>
          p.toLowerCase(),
        );
        expect(params.some((p) => p.startsWith('x-amz-checksum-'))).toBe(false);
        expect(params).not.toContain('x-amz-sdk-checksum-algorithm');
      }

      await storage.abortMultipartUpload(key, uploadId);
      await publicModule.close();
    });
  });

  describe('multipart upload', () => {
    it('lists the uploaded parts with their ETags and sizes', async () => {
      const key = newKey();
      const { uploadId, parts } = await uploadTwoParts(key);

      const listed = await storage.listParts(key, uploadId);

      expect(listed).toEqual([
        { partNumber: 1, etag: parts[0].etag, sizeBytes: FIRST_PART_SIZE },
        { partNumber: 2, etag: parts[1].etag, sizeBytes: LAST_PART_SIZE },
      ]);
      await storage.abortMultipartUpload(key, uploadId);
    });

    it('completes parts given out of order into an object with the summed size', async () => {
      const key = newKey();
      const { uploadId, parts } = await uploadTwoParts(key);

      await storage.completeMultipartUpload(
        key,
        uploadId,
        [...parts].reverse(),
      );

      const head = await storage.headObject(key);
      expect(head).toEqual({
        sizeBytes: FIRST_PART_SIZE + LAST_PART_SIZE,
        contentType: 'video/mp4',
      });
    });

    it('throws StorageNoSuchUploadError when completing an already completed upload', async () => {
      const key = newKey();
      const { uploadId, parts } = await uploadTwoParts(key);
      await storage.completeMultipartUpload(key, uploadId, parts);

      await expect(
        storage.completeMultipartUpload(key, uploadId, parts),
      ).rejects.toBeInstanceOf(StorageNoSuchUploadError);
    });

    it('throws StorageInvalidPartsError when a part ETag is invalid', async () => {
      const key = newKey();
      const { uploadId, parts } = await uploadTwoParts(key);

      await expect(
        storage.completeMultipartUpload(key, uploadId, [
          parts[0],
          { partNumber: 2, etag: '"00000000000000000000000000000000"' },
        ]),
      ).rejects.toBeInstanceOf(StorageInvalidPartsError);
      await storage.abortMultipartUpload(key, uploadId);
    });
  });

  describe('headObject', () => {
    it('returns null for a missing key', async () => {
      await expect(storage.headObject(newKey())).resolves.toBeNull();
    });
  });

  describe('putObject / deleteObject', () => {
    it('writes an object and removes it', async () => {
      const key = newKey();
      await storage.putObject(key, Buffer.from('thumbnail'), 'image/jpeg');
      expect(await storage.headObject(key)).toEqual({
        sizeBytes: 9,
        contentType: 'image/jpeg',
      });

      await storage.deleteObject(key);
      expect(await storage.headObject(key)).toBeNull();
    });
  });

  describe('presignGetObject', () => {
    const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    let key: string;

    beforeAll(async () => {
      key = newKey();
      await storage.putObject(key, body, 'video/mp4');
    });

    it('serves byte ranges with 206 Partial Content', async () => {
      const url = await storage.presignGetObject(key, {
        ttlSeconds: TTL_SECONDS,
        signer: 'internal',
      });

      const res = await fetch(url, { headers: { Range: 'bytes=0-99' } });

      expect(res.status).toBe(206);
      const received = Buffer.from(await res.arrayBuffer());
      expect(received).toHaveLength(100);
      expect(received.equals(body.subarray(0, 100))).toBe(true);
    });

    it('makes the storage answer with the requested Content-Disposition', async () => {
      const disposition = 'attachment; filename="my-video.mp4"';
      const url = await storage.presignGetObject(key, {
        ttlSeconds: TTL_SECONDS,
        signer: 'public',
        contentDisposition: disposition,
      });

      const res = await fetch(url);

      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toBe(disposition);
      await res.arrayBuffer();
    });
  });
});
