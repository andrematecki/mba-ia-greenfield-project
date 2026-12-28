import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError, type Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import {
  UnsupportedVideoFormatException,
  UploadTooLargeException,
} from '../common/exceptions/domain.exception';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VideosService } from './videos.service';

const MIB = 1024 * 1024;
const upload = {
  maxBytes: 100 * MIB,
  partSizeBytes: 8 * MIB,
  urlTtlSeconds: 600,
};

function codeCollision(): QueryFailedError {
  const err = new QueryFailedError('INSERT', [], new Error('duplicate'));
  Object.assign(err, {
    code: '23505',
    detail: 'Key (code)=(abc) already exists.',
  });
  return err;
}

describe('VideosService — createDraft', () => {
  let service: VideosService;
  let repo: jest.Mocked<Pick<Repository<Video>, 'create' | 'insert'>>;
  let storage: jest.Mocked<
    Pick<
      StorageService,
      'createMultipartUpload' | 'presignUploadParts' | 'abortMultipartUpload'
    >
  >;
  let channels: jest.Mocked<Pick<ChannelsService, 'findByUserId'>>;

  beforeEach(async () => {
    repo = {
      create: jest.fn((fields) => fields as Video),
      insert: jest.fn().mockResolvedValue({}),
    } as any;
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      presignUploadParts: jest.fn(
        (
          _key: string,
          _uploadId: string,
          partNumbers: number[],
          _ttl: number,
        ) =>
          Promise.resolve(
            partNumbers.map((partNumber) => ({
              partNumber,
              url: `http://storage/part/${partNumber}`,
            })),
          ),
      ),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
    };
    channels = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'channel-1' } as Channel),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repo },
        { provide: StorageService, useValue: storage },
        { provide: ChannelsService, useValue: channels },
        { provide: uploadConfig.KEY, useValue: upload },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  it.each([
    ['clip.avi', 'video/x-msvideo'],
    ['clip.mp4', 'video/x-msvideo'],
    ['clip.mp4', 'video/webm'],
    ['clip.webm', 'video/mp4'],
    ['clip', 'video/mp4'],
  ])(
    'rejects %s declared as %s with UNSUPPORTED_VIDEO_FORMAT',
    async (filename, content_type) => {
      await expect(
        service.createDraft('user-1', {
          filename,
          content_type,
          size_bytes: MIB,
        }),
      ).rejects.toBeInstanceOf(UnsupportedVideoFormatException);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    },
  );

  it('accepts the extension case-insensitively and stores the canonical MIME', async () => {
    await service.createDraft('user-1', {
      filename: 'Holiday.WEBM',
      content_type: 'video/webm',
      size_bytes: MIB,
    });

    const [key, contentType] = storage.createMultipartUpload.mock.calls[0];
    expect(key).toMatch(/^videos\/[0-9a-f-]{36}\/original\.webm$/);
    expect(contentType).toBe('video/webm');
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Holiday', storage_key: key }),
    );
  });

  it('rejects size_bytes above maxBytes with UPLOAD_TOO_LARGE and accepts exactly maxBytes', async () => {
    await expect(
      service.createDraft('user-1', {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: upload.maxBytes + 1,
      }),
    ).rejects.toBeInstanceOf(UploadTooLargeException);
    expect(storage.createMultipartUpload).not.toHaveBeenCalled();

    await expect(
      service.createDraft('user-1', {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: upload.maxBytes,
      }),
    ).resolves.toBeDefined();
  });

  it.each([
    [1, 1],
    [8 * MIB, 1],
    [8 * MIB + 1, 2],
    [20 * MIB, 3],
  ])(
    'for size_bytes=%d returns part_count=%d with one URL per part',
    async (size_bytes, expectedCount) => {
      const before = Date.now();
      const res = await service.createDraft('user-1', {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes,
      });

      expect(res.upload.part_size_bytes).toBe(upload.partSizeBytes);
      expect(res.upload.part_count).toBe(expectedCount);
      expect(res.upload.part_urls.map((p) => p.part_number)).toEqual(
        Array.from({ length: expectedCount }, (_, i) => i + 1),
      );
      expect(storage.presignUploadParts).toHaveBeenCalledWith(
        expect.any(String),
        'upload-1',
        expect.any(Array),
        upload.urlTtlSeconds,
      );
      const expiresAt = Date.parse(res.upload.expires_at);
      expect(expiresAt).toBeGreaterThanOrEqual(
        before + upload.urlTtlSeconds * 1000,
      );
    },
  );

  it('truncates the derived title to 100 chars', async () => {
    const res = await service.createDraft('user-1', {
      filename: `${'a'.repeat(150)}.mp4`,
      content_type: 'video/mp4',
      size_bytes: MIB,
    });
    expect(res.title).toBe('a'.repeat(100));
  });

  it('retries with a new code when the insert hits the code unique constraint', async () => {
    repo.insert
      .mockRejectedValueOnce(codeCollision())
      .mockResolvedValueOnce({} as any);

    const res = await service.createDraft('user-1', {
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: MIB,
    });

    expect(repo.insert).toHaveBeenCalledTimes(2);
    const firstCode = (repo.insert.mock.calls[0][0] as Video).code;
    const secondCode = (repo.insert.mock.calls[1][0] as Video).code;
    expect(firstCode).not.toBe(secondCode);
    expect(res.code).toBe(secondCode);
    expect(storage.createMultipartUpload).toHaveBeenCalledTimes(1);
    expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
  });

  it('gives up after the bounded number of code collisions and aborts the multipart', async () => {
    repo.insert.mockRejectedValue(codeCollision());

    await expect(
      service.createDraft('user-1', {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: MIB,
      }),
    ).rejects.toBeInstanceOf(QueryFailedError);
    expect(repo.insert).toHaveBeenCalledTimes(5);
    expect(storage.abortMultipartUpload).toHaveBeenCalledTimes(1);
  });

  it('aborts the multipart and rethrows when the insert fails for another reason', async () => {
    const failure = new Error('db down');
    repo.insert.mockRejectedValueOnce(failure);

    await expect(
      service.createDraft('user-1', {
        filename: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: MIB,
      }),
    ).rejects.toBe(failure);
    expect(repo.insert).toHaveBeenCalledTimes(1);
    const [key, uploadId] = storage.abortMultipartUpload.mock.calls[0];
    expect(key).toBe(storage.createMultipartUpload.mock.calls[0][0]);
    expect(uploadId).toBe('upload-1');
    expect(storage.presignUploadParts).not.toHaveBeenCalled();
  });
});
