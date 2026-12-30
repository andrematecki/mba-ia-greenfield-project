import { Test } from '@nestjs/testing';
import { UnrecoverableError, type Job } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { VideoFailureReason } from '../videos/video-failure-reason';
import type { ProcessVideoJobData } from '../videos/video-processing.constants';
import { VideosService } from '../videos/videos.service';
import {
  MediaProbeError,
  MediaThumbnailError,
  MediaTimeoutError,
} from './media.errors';
import { MediaService, type MediaProbe } from './media.service';
import { VideoProcessingProcessor } from './video-processing.processor';

const VIDEO_ID = '0b3f8a2e-5a7c-4c9e-9a1d-2f6e4b8c1d3a';
const SOURCE_URL = 'http://minio:9000/streamtube-test/original?signed';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

const SUPPORTED_PROBE: MediaProbe = {
  formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
  durationSeconds: 12.5,
  video: { codec: 'h264', width: 1920, height: 1080 },
  audio: { codec: 'aac' },
};

function video(status: VideoProcessingStatus): Video {
  return {
    id: VIDEO_ID,
    storage_key: `videos/${VIDEO_ID}/original.mp4`,
    processing_status: status,
  } as Video;
}

function job(
  attemptsMade = 0,
  opts: { attempts?: number } = { attempts: 3 },
): Job<ProcessVideoJobData> {
  return {
    id: VIDEO_ID,
    data: { videoId: VIDEO_ID },
    attemptsMade,
    opts,
  } as Job<ProcessVideoJobData>;
}

describe('VideoProcessingProcessor', () => {
  let processor: VideoProcessingProcessor;
  let videos: jest.Mocked<
    Pick<VideosService, 'findById' | 'markReady' | 'markFailed'>
  >;
  let storage: jest.Mocked<
    Pick<StorageService, 'headObject' | 'presignGetObject' | 'putObject'>
  >;
  let media: jest.Mocked<Pick<MediaService, 'probe' | 'extractThumbnail'>>;

  beforeEach(async () => {
    videos = {
      findById: jest
        .fn()
        .mockResolvedValue(video(VideoProcessingStatus.PROCESSING)),
      markReady: jest.fn().mockResolvedValue(true),
      markFailed: jest.fn().mockResolvedValue(true),
    };
    storage = {
      headObject: jest
        .fn()
        .mockResolvedValue({ sizeBytes: 1024, contentType: 'video/mp4' }),
      presignGetObject: jest.fn().mockResolvedValue(SOURCE_URL),
      putObject: jest.fn().mockResolvedValue(undefined),
    };
    media = {
      probe: jest.fn().mockResolvedValue(SUPPORTED_PROBE),
      extractThumbnail: jest.fn().mockResolvedValue(JPEG),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingProcessor,
        { provide: VideosService, useValue: videos },
        { provide: StorageService, useValue: storage },
        { provide: MediaService, useValue: media },
      ],
    }).compile();
    processor = module.get(VideoProcessingProcessor);
  });

  describe('process', () => {
    it('probes and thumbnails the original through an internal URL, stores the JPEG and marks the video ready', async () => {
      await processor.process(job());

      expect(storage.presignGetObject).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/original.mp4`,
        expect.objectContaining({ signer: 'internal' }),
      );
      expect(media.probe).toHaveBeenCalledWith(SOURCE_URL);
      expect(media.extractThumbnail).toHaveBeenCalledWith(SOURCE_URL, 12.5);
      expect(storage.putObject).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/thumbnail.jpg`,
        JPEG,
        'image/jpeg',
      );
      expect(videos.markReady).toHaveBeenCalledWith(VIDEO_ID, {
        durationSeconds: 12.5,
        width: 1920,
        height: 1080,
        videoCodec: 'h264',
        audioCodec: 'aac',
        thumbnailKey: `videos/${VIDEO_ID}/thumbnail.jpg`,
      });
      expect(videos.markFailed).not.toHaveBeenCalled();
    });

    it('records a null audio codec for a video without an audio track', async () => {
      media.probe.mockResolvedValue({ ...SUPPORTED_PROBE, audio: null });

      await processor.process(job());

      expect(videos.markReady).toHaveBeenCalledWith(
        VIDEO_ID,
        expect.objectContaining({ audioCodec: null }),
      );
    });

    it.each([
      VideoProcessingStatus.DRAFT,
      VideoProcessingStatus.READY,
      VideoProcessingStatus.FAILED,
    ])('ends without effect when the video is %s', async (status) => {
      videos.findById.mockResolvedValue(video(status));

      await expect(processor.process(job())).resolves.toBeUndefined();

      expect(media.probe).not.toHaveBeenCalled();
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(videos.markReady).not.toHaveBeenCalled();
      expect(videos.markFailed).not.toHaveBeenCalled();
    });

    it('ends without effect when the video no longer exists', async () => {
      videos.findById.mockResolvedValue(null);

      await expect(processor.process(job())).resolves.toBeUndefined();

      expect(media.probe).not.toHaveBeenCalled();
      expect(videos.markFailed).not.toHaveBeenCalled();
    });

    it('marks UNSUPPORTED_FORMAT and throws UnrecoverableError when the codecs are outside the list', async () => {
      media.probe.mockResolvedValue({
        ...SUPPORTED_PROBE,
        video: { ...SUPPORTED_PROBE.video, codec: 'mpeg4' },
      });

      await expect(processor.process(job())).rejects.toBeInstanceOf(
        UnrecoverableError,
      );

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoFailureReason.UNSUPPORTED_FORMAT,
      );
      expect(media.extractThumbnail).not.toHaveBeenCalled();
      expect(videos.markReady).not.toHaveBeenCalled();
    });

    it('marks PROBE_FAILED and throws UnrecoverableError when ffprobe fails', async () => {
      media.probe.mockRejectedValue(new MediaProbeError('no video stream'));

      await expect(processor.process(job())).rejects.toBeInstanceOf(
        UnrecoverableError,
      );

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoFailureReason.PROBE_FAILED,
      );
      expect(videos.markReady).not.toHaveBeenCalled();
    });

    it('marks THUMBNAIL_FAILED and throws UnrecoverableError when ffmpeg yields no frame', async () => {
      media.extractThumbnail.mockRejectedValue(
        new MediaThumbnailError('empty output'),
      );

      await expect(processor.process(job())).rejects.toBeInstanceOf(
        UnrecoverableError,
      );

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoFailureReason.THUMBNAIL_FAILED,
      );
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(videos.markReady).not.toHaveBeenCalled();
    });

    it('marks PROBE_FAILED and throws UnrecoverableError when the original is missing from the storage', async () => {
      storage.headObject.mockResolvedValue(null);

      await expect(processor.process(job())).rejects.toBeInstanceOf(
        UnrecoverableError,
      );

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoFailureReason.PROBE_FAILED,
      );
      expect(media.probe).not.toHaveBeenCalled();
    });

    it('checks the original through the storage before running ffprobe', async () => {
      await processor.process(job());

      expect(storage.headObject).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/original.mp4`,
      );
      expect(storage.headObject.mock.invocationCallOrder[0]).toBeLessThan(
        media.probe.mock.invocationCallOrder[0],
      );
    });

    it.each([
      [
        'checking the original (storage unavailable)',
        () => storage.headObject.mockRejectedValue(new Error('ECONNREFUSED')),
      ],
      [
        'probing (media command timed out)',
        () =>
          media.probe.mockRejectedValue(new MediaTimeoutError('ffprobe', 1000)),
      ],
      [
        'thumbnailing (media command timed out)',
        () =>
          media.extractThumbnail.mockRejectedValue(
            new MediaTimeoutError('ffmpeg', 1000),
          ),
      ],
      [
        'presigning',
        () => storage.presignGetObject.mockRejectedValue(new Error('down')),
      ],
      ['probing', () => media.probe.mockRejectedValue(new Error('EIO'))],
      [
        'thumbnailing',
        () => media.extractThumbnail.mockRejectedValue(new Error('EIO')),
      ],
      [
        'storing the thumbnail',
        () => storage.putObject.mockRejectedValue(new Error('down')),
      ],
    ])(
      'rethrows a transient error while %s as a retryable error without marking the video',
      async (_step, arrange) => {
        arrange();

        const err = await processor.process(job()).catch((e: unknown) => e);

        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(UnrecoverableError);
        expect(videos.markFailed).not.toHaveBeenCalled();
        expect(videos.markReady).not.toHaveBeenCalled();
      },
    );
  });

  describe('onFailed', () => {
    it('marks PROCESSING_ERROR once the last attempt has failed', async () => {
      await processor.onFailed(job(3), new Error('storage down'));

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoFailureReason.PROCESSING_ERROR,
      );
    });

    it.each([1, 2])(
      'does nothing after attempt %i of 3 (the job will be retried)',
      async (attemptsMade) => {
        await processor.onFailed(job(attemptsMade), new Error('down'));

        expect(videos.markFailed).not.toHaveBeenCalled();
      },
    );

    it('does nothing after an UnrecoverableError on the first attempt', async () => {
      await processor.onFailed(
        job(1),
        new UnrecoverableError('UNSUPPORTED_FORMAT'),
      );

      expect(videos.markFailed).not.toHaveBeenCalled();
    });

    it('treats a job without attempts as a single-attempt job', async () => {
      await processor.onFailed(job(1, {}), new Error('down'));

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        VideoFailureReason.PROCESSING_ERROR,
      );
    });

    it('ignores a failed event without a job', async () => {
      await processor.onFailed(undefined, new Error('down'));

      expect(videos.markFailed).not.toHaveBeenCalled();
    });

    it('does not reject when marking the video fails', async () => {
      videos.markFailed.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(job(3), new Error('down')),
      ).resolves.toBeUndefined();
    });
  });
});
