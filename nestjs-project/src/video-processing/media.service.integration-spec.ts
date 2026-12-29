import { randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { clearTestBucket } from '../test/minio';
import {
  FIXTURE_DURATION_SECONDS,
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  createVideoFixtures,
  type VideoFixture,
  type VideoFixtureName,
} from '../test/video-fixtures';
import { isSupportedMedia } from './media-format';
import { MediaProbeError, MediaTimeoutError } from './media.errors';
import { MediaService, runMediaCommand } from './media.service';
import { THUMBNAIL_WIDTH } from './video-processing.constants';

// Fixtures are encoded by ffmpeg and uploaded to MinIO before the suite.
jest.setTimeout(60_000);

/** Reads width and height from the first SOF marker of a JPEG. */
function jpegSize(jpeg: Buffer): { width: number; height: number } {
  expect(jpeg.readUInt16BE(0)).toBe(0xffd8); // SOI
  let offset = 2;
  while (offset < jpeg.length) {
    const marker = jpeg.readUInt16BE(offset);
    const length = jpeg.readUInt16BE(offset + 2);
    // SOF0..SOF15, excluding DHT (C4), JPG (C8) and DAC (CC)
    if (
      marker >= 0xffc0 &&
      marker <= 0xffcf &&
      ![0xffc4, 0xffc8, 0xffcc].includes(marker)
    ) {
      return {
        height: jpeg.readUInt16BE(offset + 5),
        width: jpeg.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + length;
  }
  throw new Error('No SOF marker found in JPEG');
}

describe('MediaService (integration)', () => {
  const prefix = `media-fixtures/${randomUUID()}`;
  let module: TestingModule;
  let media: MediaService;
  let fixtures: Record<VideoFixtureName, VideoFixture>;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
      providers: [MediaService],
    }).compile();
    media = module.get(MediaService);
    fixtures = await createVideoFixtures(module.get(StorageService), prefix);
  });

  afterAll(async () => {
    await clearTestBucket(prefix);
    await module.close();
  });

  describe('probe', () => {
    it('reads duration, dimensions and codecs of the MP4 H.264 + AAC fixture', async () => {
      const result = await media.probe(fixtures.mp4H264Aac.url);

      expect(result.formatName.split(',')).toContain('mp4');
      expect(result.durationSeconds).toBeCloseTo(FIXTURE_DURATION_SECONDS, 1);
      expect(result.video).toEqual({
        codec: 'h264',
        width: FIXTURE_WIDTH,
        height: FIXTURE_HEIGHT,
      });
      expect(result.audio).toEqual({ codec: 'aac' });
    });

    it('reads the codecs of the WebM VP9 + Opus fixture', async () => {
      const result = await media.probe(fixtures.webmVp9Opus.url);

      expect(result.formatName.split(',')).toContain('webm');
      expect(result.durationSeconds).toBeCloseTo(FIXTURE_DURATION_SECONDS, 1);
      expect(result.video.codec).toBe('vp9');
      expect(result.audio).toEqual({ codec: 'opus' });
    });

    it('reports a missing audio track as null', async () => {
      const result = await media.probe(fixtures.mp4Mpeg4.url);

      expect(result.video.codec).toBe('mpeg4');
      expect(result.audio).toBeNull();
    });

    it('throws MediaProbeError for a corrupt file', async () => {
      await expect(media.probe(fixtures.corrupt.url)).rejects.toBeInstanceOf(
        MediaProbeError,
      );
    });

    it('throws MediaProbeError when the object does not exist', async () => {
      const storage = module.get(StorageService);
      const url = await storage.presignGetObject(`${prefix}/missing.mp4`, {
        ttlSeconds: 60,
        signer: 'internal',
      });

      await expect(media.probe(url)).rejects.toBeInstanceOf(MediaProbeError);
    });
  });

  describe('isSupportedMedia on real probes', () => {
    it('accepts the MP4 H.264 + AAC and WebM VP9 + Opus fixtures', async () => {
      expect(isSupportedMedia(await media.probe(fixtures.mp4H264Aac.url))).toBe(
        true,
      );
      expect(
        isSupportedMedia(await media.probe(fixtures.webmVp9Opus.url)),
      ).toBe(true);
    });

    it('rejects the mpeg4 fixture', async () => {
      expect(isSupportedMedia(await media.probe(fixtures.mp4Mpeg4.url))).toBe(
        false,
      );
    });
  });

  describe('extractThumbnail', () => {
    it.each<VideoFixtureName>(['mp4H264Aac', 'webmVp9Opus'])(
      'returns a %s JPEG 1280 px wide with the source aspect ratio',
      async (name) => {
        const jpeg = await media.extractThumbnail(
          fixtures[name].url,
          FIXTURE_DURATION_SECONDS,
        );

        expect(jpegSize(jpeg)).toEqual({
          width: THUMBNAIL_WIDTH,
          height: (THUMBNAIL_WIDTH * FIXTURE_HEIGHT) / FIXTURE_WIDTH,
        });
        expect(jpeg.readUInt16BE(jpeg.length - 2)).toBe(0xffd9); // EOI
      },
    );

    it('still produces a frame when the duration is unknown', async () => {
      const jpeg = await media.extractThumbnail(fixtures.mp4H264Aac.url, null);

      expect(jpegSize(jpeg).width).toBe(THUMBNAIL_WIDTH);
    });
  });

  describe('runMediaCommand timeout', () => {
    it('kills a process that outlives the timeout and rejects with MediaTimeoutError', async () => {
      const started = Date.now();

      await expect(
        runMediaCommand('sleep', ['10'], 200),
      ).rejects.toBeInstanceOf(MediaTimeoutError);

      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('resolves normally when the process finishes within the timeout', async () => {
      const result = await runMediaCommand('ffprobe', ['-version'], 10_000);

      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString('utf8')).toContain('ffprobe version');
    });
  });
});
