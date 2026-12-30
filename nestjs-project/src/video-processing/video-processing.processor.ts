import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { videoThumbnailKey } from '../storage/storage.keys';
import { StorageService } from '../storage/storage.service';
import { VideoProcessingStatus } from '../videos/entities/video.entity';
import { VideoFailureReason } from '../videos/video-failure-reason';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../videos/video-processing.constants';
import { VideosService } from '../videos/videos.service';
import { isSupportedMedia } from './media-format';
import { MediaProbeError, MediaThumbnailError } from './media.errors';
import { MediaService, type MediaProbe } from './media.service';
import {
  SOURCE_URL_TTL_SECONDS,
  THUMBNAIL_CONTENT_TYPE,
} from './video-processing.constants';

/**
 * Consumes `process-video`: probes the original, checks the real format,
 * stores a thumbnail and closes the status cycle in `ready` or `failed`.
 * Content errors are final (no retry); any other error (storage unavailable,
 * a media command timing out) is retried.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly mediaService: MediaService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videosService.findById(videoId);
    // Second idempotency barrier besides the deterministic jobId.
    if (video?.processing_status !== VideoProcessingStatus.PROCESSING) {
      this.logger.warn(
        `Skipping job ${job.id}: video ${videoId} is not in processing`,
      );
      return;
    }

    // ffprobe reports an unreachable storage like a broken file (non-zero
    // exit), so check the original through the SDK first: an unavailable
    // storage throws here and the job is retried instead of failing for good.
    const original = await this.storageService.headObject(video.storage_key);
    if (!original) {
      await this.failPermanently(
        videoId,
        VideoFailureReason.PROBE_FAILED,
        `original ${video.storage_key} not found in the storage`,
      );
    }

    const sourceUrl = await this.storageService.presignGetObject(
      video.storage_key,
      { ttlSeconds: SOURCE_URL_TTL_SECONDS, signer: 'internal' },
    );

    const probe = await this.probe(videoId, sourceUrl);
    if (!isSupportedMedia(probe)) {
      await this.failPermanently(
        videoId,
        VideoFailureReason.UNSUPPORTED_FORMAT,
        `container ${probe.formatName}, video ${probe.video.codec}, audio ${probe.audio?.codec ?? 'none'}`,
      );
    }

    const thumbnail = await this.extractThumbnail(
      videoId,
      sourceUrl,
      probe.durationSeconds,
    );
    const thumbnailKey = videoThumbnailKey(videoId);
    await this.storageService.putObject(
      thumbnailKey,
      thumbnail,
      THUMBNAIL_CONTENT_TYPE,
    );

    await this.videosService.markReady(videoId, {
      durationSeconds: probe.durationSeconds,
      width: probe.video.width,
      height: probe.video.height,
      videoCodec: probe.video.codec,
      audioCodec: probe.audio?.codec ?? null,
      thumbnailKey,
    });
  }

  /**
   * Runs after every failed attempt. Only the last one marks the video
   * `failed`; `markFailed` leaves a reason already written untouched, and the
   * original object is never removed.
   */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < attempts) return;
    try {
      const marked = await this.videosService.markFailed(
        job.data.videoId,
        VideoFailureReason.PROCESSING_ERROR,
      );
      if (marked) {
        this.logger.error(
          `Video ${job.data.videoId} failed after ${job.attemptsMade} attempts: ${error.message}`,
        );
      }
    } catch (err) {
      // Event handler: rethrowing would only surface as an unhandled rejection.
      this.logger.error(
        `Could not mark video ${job.data.videoId} as failed`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  private async probe(videoId: string, url: string): Promise<MediaProbe> {
    try {
      return await this.mediaService.probe(url);
    } catch (err) {
      if (err instanceof MediaProbeError) {
        return this.failPermanently(
          videoId,
          VideoFailureReason.PROBE_FAILED,
          err.message,
        );
      }
      throw err;
    }
  }

  private async extractThumbnail(
    videoId: string,
    url: string,
    durationSeconds: number | null,
  ): Promise<Buffer> {
    try {
      return await this.mediaService.extractThumbnail(url, durationSeconds);
    } catch (err) {
      if (err instanceof MediaThumbnailError) {
        return this.failPermanently(
          videoId,
          VideoFailureReason.THUMBNAIL_FAILED,
          err.message,
        );
      }
      throw err;
    }
  }

  /** Records a content failure and stops BullMQ from retrying the job. */
  private async failPermanently(
    videoId: string,
    reason: VideoFailureReason,
    detail: string,
  ): Promise<never> {
    await this.videosService.markFailed(videoId, reason);
    throw new UnrecoverableError(`${reason}: ${detail}`);
  }
}
