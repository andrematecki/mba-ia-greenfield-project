import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError, type Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import {
  UnsupportedVideoFormatException,
  UploadTooLargeException,
  VideoAccessDeniedException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import uploadConfig from '../config/upload.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from './entities/video.entity';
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

describe('VideosService — findOwnedByCode / getUploadState', () => {
  const CODE = 'AbCdEfGhIjK';
  let service: VideosService;
  let repo: jest.Mocked<Pick<Repository<Video>, 'findOneBy'>>;
  let storage: jest.Mocked<
    Pick<StorageService, 'listParts' | 'presignUploadParts'>
  >;
  let channels: jest.Mocked<Pick<ChannelsService, 'findByUserId'>>;

  function draft(overrides: Partial<Video> = {}): Video {
    return {
      id: 'video-1',
      code: CODE,
      channel_id: 'channel-1',
      size_bytes: 2 * upload.partSizeBytes + 1,
      processing_status: VideoProcessingStatus.DRAFT,
      storage_key: 'videos/video-1/original.mp4',
      upload_id: 'upload-1',
      ...overrides,
    } as Video;
  }

  beforeEach(async () => {
    repo = { findOneBy: jest.fn().mockResolvedValue(draft()) };
    storage = {
      listParts: jest.fn().mockResolvedValue([]),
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

  it('should raise VIDEO_NOT_FOUND for an invalid code format without querying the DB', async () => {
    await expect(service.findOwnedByCode('curto', 'user-1')).rejects.toThrow(
      VideoNotFoundException,
    );
    expect(repo.findOneBy).not.toHaveBeenCalled();
  });

  it('should raise VIDEO_NOT_FOUND for an unknown code', async () => {
    repo.findOneBy.mockResolvedValue(null);

    await expect(service.findOwnedByCode(CODE, 'user-1')).rejects.toThrow(
      VideoNotFoundException,
    );
    expect(repo.findOneBy).toHaveBeenCalledWith({ code: CODE });
  });

  it('should raise VIDEO_ACCESS_DENIED when the video belongs to another channel', async () => {
    channels.findByUserId.mockResolvedValue({ id: 'channel-2' } as Channel);

    await expect(service.findOwnedByCode(CODE, 'user-2')).rejects.toThrow(
      VideoAccessDeniedException,
    );
  });

  it('should raise VIDEO_ACCESS_DENIED when the user has no channel', async () => {
    channels.findByUserId.mockResolvedValue(null);

    await expect(service.findOwnedByCode(CODE, 'user-2')).rejects.toThrow(
      VideoAccessDeniedException,
    );
  });

  it('should return upload null without touching the storage outside draft', async () => {
    repo.findOneBy.mockResolvedValue(
      draft({
        processing_status: VideoProcessingStatus.PROCESSING,
        upload_id: null,
      }),
    );

    const res = await service.getUploadState(CODE, 'user-1');

    expect(res).toEqual({
      code: CODE,
      processing_status: VideoProcessingStatus.PROCESSING,
      upload: null,
    });
    expect(storage.listParts).not.toHaveBeenCalled();
    expect(storage.presignUploadParts).not.toHaveBeenCalled();
  });

  it('should presign only the parts missing from ListParts', async () => {
    storage.listParts.mockResolvedValue([
      { partNumber: 2, etag: '"etag-2"', sizeBytes: upload.partSizeBytes },
    ]);

    const res = await service.getUploadState(CODE, 'user-1');

    expect(storage.listParts).toHaveBeenCalledWith(
      'videos/video-1/original.mp4',
      'upload-1',
    );
    expect(storage.presignUploadParts).toHaveBeenCalledWith(
      'videos/video-1/original.mp4',
      'upload-1',
      [1, 3],
      upload.urlTtlSeconds,
    );
    expect(res.upload).toMatchObject({
      part_size_bytes: upload.partSizeBytes,
      part_count: 3,
      uploaded_parts: [
        { part_number: 2, etag: '"etag-2"', size_bytes: upload.partSizeBytes },
      ],
      part_urls: [
        { part_number: 1, url: 'http://storage/part/1' },
        { part_number: 3, url: 'http://storage/part/3' },
      ],
    });
    expect(Date.parse(res.upload!.expires_at)).toBeGreaterThan(Date.now());
  });

  it('should return no part URLs and skip presigning when every part was received', async () => {
    storage.listParts.mockResolvedValue(
      [1, 2, 3].map((partNumber) => ({
        partNumber,
        etag: `"etag-${partNumber}"`,
        sizeBytes: 1,
      })),
    );

    const res = await service.getUploadState(CODE, 'user-1');

    expect(res.upload!.part_urls).toEqual([]);
    expect(res.upload!.uploaded_parts).toHaveLength(3);
    expect(storage.presignUploadParts).not.toHaveBeenCalled();
  });
});
