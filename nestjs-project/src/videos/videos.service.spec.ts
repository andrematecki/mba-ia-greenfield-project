import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError, type Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import type { Channel } from '../channels/entities/channel.entity';
import {
  UnsupportedVideoFormatException,
  UploadAlreadyCompletedException,
  UploadIncompleteException,
  UploadNotCompletedException,
  UploadSizeMismatchException,
  UploadTooLargeException,
  VideoAccessDeniedException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import uploadConfig from '../config/upload.config';
import {
  StorageInvalidPartsError,
  StorageNoSuchUploadError,
} from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
} from './video-processing.constants';
import { attachmentDisposition, VideosService } from './videos.service';

const MIB = 1024 * 1024;
const upload = {
  maxBytes: 100 * MIB,
  partSizeBytes: 8 * MIB,
  urlTtlSeconds: 600,
};
const storageSettings = { videoUrlTtlSeconds: 42 };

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
        { provide: storageConfig.KEY, useValue: storageSettings },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: {} },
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
        { provide: storageConfig.KEY, useValue: storageSettings },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: {} },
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

describe('VideosService — completeUpload', () => {
  const CODE = 'AbCdEfGhIjK';
  // Two parts with the 8 MiB part size of `upload`.
  const SIZE = upload.partSizeBytes + 1;
  const KEY = 'videos/video-1/original.mp4';
  const dto = {
    parts: [
      { part_number: 2, etag: '"etag-2"' },
      { part_number: 1, etag: '"etag-1"' },
    ],
  };
  let service: VideosService;
  let repo: jest.Mocked<
    Pick<Repository<Video>, 'findOneBy' | 'findOneByOrFail' | 'update'>
  >;
  let storage: jest.Mocked<
    Pick<
      StorageService,
      'completeMultipartUpload' | 'headObject' | 'deleteObject'
    >
  >;
  let queue: { add: jest.Mock };
  // Records the order of side effects to prove the enqueue follows the update.
  let calls: string[];

  function video(overrides: Partial<Video> = {}): Video {
    return {
      id: 'video-1',
      code: CODE,
      channel_id: 'channel-1',
      size_bytes: SIZE,
      processing_status: VideoProcessingStatus.DRAFT,
      storage_key: KEY,
      upload_id: 'upload-1',
      ...overrides,
    } as Video;
  }

  beforeEach(async () => {
    calls = [];
    repo = {
      findOneBy: jest.fn().mockResolvedValue(video()),
      findOneByOrFail: jest.fn(),
      update: jest.fn(() => {
        calls.push('update');
        return Promise.resolve({ affected: 1, raw: [], generatedMaps: [] });
      }),
    } as any;
    storage = {
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      headObject: jest
        .fn()
        .mockResolvedValue({ sizeBytes: SIZE, contentType: 'video/mp4' }),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    queue = {
      add: jest.fn(() => {
        calls.push('enqueue');
        return Promise.resolve({});
      }),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repo },
        { provide: StorageService, useValue: storage },
        {
          provide: ChannelsService,
          useValue: {
            findByUserId: jest
              .fn()
              .mockResolvedValue({ id: 'channel-1' } as Channel),
          },
        },
        { provide: uploadConfig.KEY, useValue: upload },
        { provide: storageConfig.KEY, useValue: storageSettings },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  it('should complete a draft, move it to processing and enqueue after the update', async () => {
    const res = await service.completeUpload(CODE, 'user-1', dto);

    expect(res).toEqual({ code: CODE, processing_status: 'processing' });
    expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
      KEY,
      'upload-1',
      [
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 1, etag: '"etag-1"' },
      ],
    );
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'video-1', processing_status: VideoProcessingStatus.DRAFT },
      { processing_status: VideoProcessingStatus.PROCESSING, upload_id: null },
    );
    expect(queue.add).toHaveBeenCalledWith(
      PROCESS_VIDEO_JOB,
      { videoId: 'video-1' },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: 'video-1' },
    );
    expect(calls).toEqual(['update', 'enqueue']);
  });

  it('should only re-enqueue when the video is already processing', async () => {
    repo.findOneBy.mockResolvedValue(
      video({
        processing_status: VideoProcessingStatus.PROCESSING,
        upload_id: null,
      }),
    );

    const res = await service.completeUpload(CODE, 'user-1', dto);

    expect(res.processing_status).toBe('processing');
    expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(
      PROCESS_VIDEO_JOB,
      { videoId: 'video-1' },
      expect.objectContaining({ jobId: 'video-1' }),
    );
  });

  it.each([VideoProcessingStatus.READY, VideoProcessingStatus.FAILED])(
    'should raise UPLOAD_ALREADY_COMPLETED for a %s video',
    async (status) => {
      repo.findOneBy.mockResolvedValue(
        video({ processing_status: status, upload_id: null }),
      );

      await expect(
        service.completeUpload(CODE, 'user-1', dto),
      ).rejects.toBeInstanceOf(UploadAlreadyCompletedException);
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it('should raise UPLOAD_INCOMPLETE when the storage rejects the parts', async () => {
    storage.completeMultipartUpload.mockRejectedValue(
      new StorageInvalidPartsError(),
    );

    await expect(
      service.completeUpload(CODE, 'user-1', dto),
    ).rejects.toBeInstanceOf(UploadIncompleteException);
    expect(storage.headObject).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing part', [{ part_number: 1, etag: '"etag-1"' }]],
    [
      'a part beyond part_count',
      [
        { part_number: 1, etag: '"etag-1"' },
        { part_number: 3, etag: '"etag-3"' },
      ],
    ],
  ])(
    'should raise UPLOAD_INCOMPLETE for %s without calling the storage',
    async (_case, parts) => {
      await expect(
        service.completeUpload(CODE, 'user-1', { parts }),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(repo.update).not.toHaveBeenCalled();
    },
  );

  it('should reconcile an interrupted completion when NoSuchUpload finds the object', async () => {
    storage.completeMultipartUpload.mockRejectedValue(
      new StorageNoSuchUploadError(),
    );

    const res = await service.completeUpload(CODE, 'user-1', dto);

    expect(res.processing_status).toBe('processing');
    expect(storage.headObject).toHaveBeenCalledWith(KEY);
    expect(calls).toEqual(['update', 'enqueue']);
  });

  it('should raise UPLOAD_INCOMPLETE when NoSuchUpload finds no object', async () => {
    storage.completeMultipartUpload.mockRejectedValue(
      new StorageNoSuchUploadError(),
    );
    storage.headObject.mockResolvedValue(null);

    await expect(
      service.completeUpload(CODE, 'user-1', dto),
    ).rejects.toBeInstanceOf(UploadIncompleteException);
    expect(repo.update).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('should propagate unexpected storage errors without touching the video', async () => {
    const boom = new Error('network down');
    storage.completeMultipartUpload.mockRejectedValue(boom);

    await expect(service.completeUpload(CODE, 'user-1', dto)).rejects.toBe(
      boom,
    );
    expect(storage.headObject).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('should delete the object and mark the video failed on a size mismatch', async () => {
    storage.headObject.mockResolvedValue({
      sizeBytes: SIZE - 1,
      contentType: 'video/mp4',
    });

    await expect(
      service.completeUpload(CODE, 'user-1', dto),
    ).rejects.toBeInstanceOf(UploadSizeMismatchException);
    expect(storage.deleteObject).toHaveBeenCalledWith(KEY);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'video-1' },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_reason: 'SIZE_MISMATCH',
        upload_id: null,
      },
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('should still enqueue when a concurrent completion already moved the video to processing', async () => {
    repo.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });
    repo.findOneByOrFail.mockResolvedValue(
      video({ processing_status: VideoProcessingStatus.PROCESSING }),
    );

    const res = await service.completeUpload(CODE, 'user-1', dto);

    expect(res.processing_status).toBe('processing');
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('should raise UPLOAD_ALREADY_COMPLETED when a concurrent request left the video failed', async () => {
    repo.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });
    repo.findOneByOrFail.mockResolvedValue(
      video({ processing_status: VideoProcessingStatus.FAILED }),
    );

    await expect(
      service.completeUpload(CODE, 'user-1', dto),
    ).rejects.toBeInstanceOf(UploadAlreadyCompletedException);
    expect(queue.add).not.toHaveBeenCalled();
  });
});

describe('VideosService — findPublicByCode / getPublicVideo', () => {
  const CODE = 'AbCdEfGhIjK';
  const CREATED_AT = new Date('2026-12-20T10:00:00.000Z');
  let service: VideosService;
  let repo: jest.Mocked<Pick<Repository<Video>, 'findOneBy'>>;
  let storage: jest.Mocked<Pick<StorageService, 'presignGetObject'>>;

  function ready(overrides: Partial<Video> = {}): Video {
    return {
      id: 'video-1',
      code: CODE,
      channel_id: 'channel-1',
      title: 'My video',
      processing_status: VideoProcessingStatus.READY,
      storage_key: 'videos/video-1/original.mp4',
      upload_id: null,
      thumbnail_key: 'videos/video-1/thumbnail.jpg',
      duration_seconds: 10.5,
      width: 1280,
      height: 720,
      created_at: CREATED_AT,
      ...overrides,
    } as Video;
  }

  beforeEach(async () => {
    repo = { findOneBy: jest.fn().mockResolvedValue(ready()) };
    storage = {
      presignGetObject: jest
        .fn()
        .mockResolvedValue('http://storage/thumbnail?signed'),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repo },
        { provide: StorageService, useValue: storage },
        { provide: ChannelsService, useValue: {} },
        { provide: uploadConfig.KEY, useValue: upload },
        { provide: storageConfig.KEY, useValue: storageSettings },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: {} },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  it('should reject an invalid code format without querying the database', async () => {
    await expect(service.findPublicByCode('x')).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
    expect(repo.findOneBy).not.toHaveBeenCalled();
  });

  it('should raise VIDEO_NOT_FOUND for an unknown code', async () => {
    repo.findOneBy.mockResolvedValue(null);

    await expect(service.findPublicByCode(CODE)).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
  });

  it.each([
    VideoProcessingStatus.DRAFT,
    VideoProcessingStatus.PROCESSING,
    VideoProcessingStatus.FAILED,
  ])('should raise VIDEO_NOT_FOUND for a %s video', async (status) => {
    repo.findOneBy.mockResolvedValue(ready({ processing_status: status }));

    await expect(service.getPublicVideo(CODE)).rejects.toBeInstanceOf(
      VideoNotFoundException,
    );
    expect(storage.presignGetObject).not.toHaveBeenCalled();
  });

  it('should sign the thumbnail with the public signer and VIDEO_URL_TTL_SECONDS', async () => {
    await service.getPublicVideo(CODE);

    expect(storage.presignGetObject).toHaveBeenCalledWith(
      'videos/video-1/thumbnail.jpg',
      { signer: 'public', ttlSeconds: storageSettings.videoUrlTtlSeconds },
    );
  });

  it('should expose only the public fields', async () => {
    const result = await service.getPublicVideo(CODE);

    expect(result).toEqual({
      code: CODE,
      title: 'My video',
      duration_seconds: 10.5,
      width: 1280,
      height: 720,
      thumbnail_url: 'http://storage/thumbnail?signed',
      created_at: '2026-12-20T10:00:00.000Z',
    });
  });

  it('should fail loudly when a ready video has no thumbnail', async () => {
    repo.findOneBy.mockResolvedValue(ready({ thumbnail_key: null }));

    await expect(service.getPublicVideo(CODE)).rejects.toThrow(
      /no processing metadata/,
    );
    expect(storage.presignGetObject).not.toHaveBeenCalled();
  });
});

describe('VideosService — getStreamUrl / getDownloadUrl', () => {
  const CODE = 'AbCdEfGhIjK';
  const OWNER_ID = 'user-1';
  const SIGNED_URL = 'http://storage/original?signed';
  let service: VideosService;
  let repo: jest.Mocked<Pick<Repository<Video>, 'findOneBy'>>;
  let storage: jest.Mocked<Pick<StorageService, 'presignGetObject'>>;
  let channels: jest.Mocked<Pick<ChannelsService, 'findByUserId'>>;

  function video(overrides: Partial<Video> = {}): Video {
    return {
      id: 'video-1',
      code: CODE,
      channel_id: 'channel-1',
      original_filename: 'meu clip.mp4',
      processing_status: VideoProcessingStatus.READY,
      storage_key: 'videos/video-1/original.mp4',
      ...overrides,
    } as Video;
  }

  beforeEach(async () => {
    repo = { findOneBy: jest.fn().mockResolvedValue(video()) };
    storage = { presignGetObject: jest.fn().mockResolvedValue(SIGNED_URL) };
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
        { provide: storageConfig.KEY, useValue: storageSettings },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: {} },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('getStreamUrl', () => {
    it('should sign the original with the public signer and VIDEO_URL_TTL_SECONDS', async () => {
      const url = await service.getStreamUrl(CODE);

      expect(url).toBe(SIGNED_URL);
      expect(storage.presignGetObject).toHaveBeenCalledWith(
        'videos/video-1/original.mp4',
        { signer: 'public', ttlSeconds: storageSettings.videoUrlTtlSeconds },
      );
    });

    it.each([
      VideoProcessingStatus.DRAFT,
      VideoProcessingStatus.PROCESSING,
      VideoProcessingStatus.FAILED,
    ])('should raise VIDEO_NOT_FOUND for a %s video', async (status) => {
      repo.findOneBy.mockResolvedValue(video({ processing_status: status }));

      await expect(service.getStreamUrl(CODE)).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
      expect(storage.presignGetObject).not.toHaveBeenCalled();
    });
  });

  describe('getDownloadUrl', () => {
    it.each([
      VideoProcessingStatus.READY,
      VideoProcessingStatus.PROCESSING,
      VideoProcessingStatus.FAILED,
    ])(
      'should sign an attachment of the original for a %s video',
      async (status) => {
        repo.findOneBy.mockResolvedValue(video({ processing_status: status }));

        const url = await service.getDownloadUrl(CODE, OWNER_ID);

        expect(url).toBe(SIGNED_URL);
        expect(storage.presignGetObject).toHaveBeenCalledWith(
          'videos/video-1/original.mp4',
          {
            signer: 'public',
            ttlSeconds: storageSettings.videoUrlTtlSeconds,
            contentDisposition: 'attachment; filename="meu clip.mp4"',
          },
        );
      },
    );

    it('should raise UPLOAD_NOT_COMPLETED for a draft video', async () => {
      repo.findOneBy.mockResolvedValue(
        video({ processing_status: VideoProcessingStatus.DRAFT }),
      );

      await expect(
        service.getDownloadUrl(CODE, OWNER_ID),
      ).rejects.toBeInstanceOf(UploadNotCompletedException);
      expect(storage.presignGetObject).not.toHaveBeenCalled();
    });

    it('should raise VIDEO_ACCESS_DENIED for a user of another channel', async () => {
      channels.findByUserId.mockResolvedValue({ id: 'channel-2' } as Channel);

      await expect(
        service.getDownloadUrl(CODE, 'user-2'),
      ).rejects.toBeInstanceOf(VideoAccessDeniedException);
      expect(storage.presignGetObject).not.toHaveBeenCalled();
    });

    it('should raise VIDEO_NOT_FOUND for an unknown code', async () => {
      repo.findOneBy.mockResolvedValue(null);

      await expect(
        service.getDownloadUrl(CODE, OWNER_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });
});

describe('attachmentDisposition', () => {
  it('should quote a plain ASCII filename as is', () => {
    expect(attachmentDisposition('meu clip.mp4')).toBe(
      'attachment; filename="meu clip.mp4"',
    );
  });

  it('should escape quotes and backslashes so the name stays one quoted string', () => {
    expect(attachmentDisposition('a"b\\c.mp4')).toBe(
      'attachment; filename="a\\"b\\\\c.mp4"',
    );
  });

  it('should remove control characters, preventing header injection', () => {
    expect(attachmentDisposition('a\r\nX-Evil: 1\t.mp4')).toBe(
      'attachment; filename="aX-Evil: 1.mp4"',
    );
  });

  it('should add the UTF-8 filename* form with an ASCII fallback for non-ASCII names', () => {
    expect(attachmentDisposition("vídeo (1)'s.mp4")).toBe(
      'attachment; filename="v_deo (1)\'s.mp4"; ' +
        "filename*=UTF-8''v%C3%ADdeo%20%281%29%27s.mp4",
    );
  });
});
