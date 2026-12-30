import { randomUUID } from 'crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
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
import { videoOriginalKey } from '../storage/storage.keys';
import { StorageService } from '../storage/storage.service';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import { generateVideoCode, VIDEO_CODE_PATTERN } from './video-code.util';
import { VideoFailureReason } from './video-failure-reason';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './video-processing.constants';

// Closed list of accepted formats: extension → the only MIME it may declare.
const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
};

const TITLE_MAX_LENGTH = 100;
const MAX_CODE_ATTEMPTS = 5;
const PG_UNIQUE_VIOLATION = '23505';
const SIZE_MISMATCH_FAILURE_REASON = 'SIZE_MISMATCH';

// TypeORM copies the pg driver error fields (code, detail) onto QueryFailedError.
interface PgErrorFields {
  code?: unknown;
  detail?: unknown;
}

function isCodeUniqueViolation(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const { code, detail } = err as QueryFailedError & PgErrorFields;
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes('(code)')
  );
}

function splitExtension(filename: string): { base: string; ext: string } {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return { base: filename, ext: '' };
  return {
    base: filename.slice(0, dot),
    ext: filename.slice(dot + 1).toLowerCase(),
  };
}

/**
 * `Content-Disposition` value for downloading the original file. Control
 * characters are removed and `"`/`\` escaped, so the name cannot break out of
 * the quoted string. A name with non-ASCII characters also gets the RFC 6266
 * `filename*` form (UTF-8), with an ASCII fallback in `filename`.
 */
export function attachmentDisposition(filename: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = filename.replace(/[\u0000-\u001f\u007f]/g, '');
  const quote = (value: string): string => value.replace(/["\\]/g, '\\$&');
  if (/^[ -~]*$/.test(clean)) {
    return `attachment; filename="${quote(clean)}"`;
  }
  const fallback = clean.replace(/[^ -~]/g, '_');
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${quote(fallback)}"; filename*=UTF-8''${encoded}`;
}

/** Metadata the worker extracts from a processed video. */
export interface VideoMetadata {
  durationSeconds: number | null;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  thumbnailKey: string;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @Inject(uploadConfig.KEY)
    private readonly upload: ConfigType<typeof uploadConfig>,
    @Inject(storageConfig.KEY)
    private readonly storage: ConfigType<typeof storageConfig>,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<ProcessVideoJobData>,
  ) {}

  async createDraft(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    const { base, ext } = splitExtension(dto.filename);
    const contentType = MIME_BY_EXTENSION[ext];
    if (!contentType || dto.content_type.toLowerCase() !== contentType) {
      throw new UnsupportedVideoFormatException();
    }
    if (dto.size_bytes > this.upload.maxBytes) {
      throw new UploadTooLargeException(this.upload.maxBytes);
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new Error(`User ${userId} has no channel`);
    }

    const id = randomUUID();
    const storageKey = videoOriginalKey(id, ext);
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      contentType,
    );

    let video: Video;
    try {
      video = await this.insertWithUniqueCode({
        id,
        channel_id: channel.id,
        title: base.slice(0, TITLE_MAX_LENGTH),
        original_filename: dto.filename,
        content_type: contentType,
        size_bytes: dto.size_bytes,
        processing_status: VideoProcessingStatus.DRAFT,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (err) {
      // No row references the multipart: release it before failing.
      try {
        await this.storageService.abortMultipartUpload(storageKey, uploadId);
      } catch (abortErr) {
        throw new AggregateError(
          [err, abortErr],
          'Video insert failed and the multipart upload could not be aborted',
        );
      }
      throw err;
    }

    const partSizeBytes = this.upload.partSizeBytes;
    const partCount = this.partCountFor(dto.size_bytes);
    const ttlSeconds = this.upload.urlTtlSeconds;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const partUrls = await this.storageService.presignUploadParts(
      storageKey,
      uploadId,
      Array.from({ length: partCount }, (_, i) => i + 1),
      ttlSeconds,
    );

    return {
      code: video.code,
      title: video.title,
      processing_status: VideoProcessingStatus.DRAFT,
      upload: {
        part_size_bytes: partSizeBytes,
        part_count: partCount,
        expires_at: expiresAt.toISOString(),
        part_urls: partUrls.map((part) => ({
          part_number: part.partNumber,
          url: part.url,
        })),
      },
    };
  }

  /**
   * Loads a video for an owner-only route. An invalid code format and an
   * unknown code both raise VIDEO_NOT_FOUND, so the two cases are
   * indistinguishable to the caller.
   */
  async findOwnedByCode(code: string, userId: string): Promise<Video> {
    if (!VIDEO_CODE_PATTERN.test(code)) {
      throw new VideoNotFoundException();
    }
    const video = await this.videos.findOneBy({ code });
    if (!video) {
      throw new VideoNotFoundException();
    }
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel || channel.id !== video.channel_id) {
      throw new VideoAccessDeniedException();
    }
    return video;
  }

  /**
   * Loads a video for a public route. An invalid code format, an unknown code
   * and a video that is not `ready` all raise VIDEO_NOT_FOUND, so the caller
   * cannot tell the cases apart.
   */
  async findPublicByCode(code: string): Promise<Video> {
    if (!VIDEO_CODE_PATTERN.test(code)) {
      throw new VideoNotFoundException();
    }
    const video = await this.videos.findOneBy({ code });
    if (!video || video.processing_status !== VideoProcessingStatus.READY) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async getPublicVideo(code: string): Promise<VideoResponseDto> {
    const video = await this.findPublicByCode(code);
    // markReady always records these together with the `ready` status.
    if (!video.thumbnail_key || video.width === null || video.height === null) {
      throw new Error(`Ready video ${video.id} has no processing metadata`);
    }
    const thumbnailUrl = await this.storageService.presignGetObject(
      video.thumbnail_key,
      { signer: 'public', ttlSeconds: this.storage.videoUrlTtlSeconds },
    );
    return {
      code: video.code,
      title: video.title,
      duration_seconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      thumbnail_url: thumbnailUrl,
      created_at: video.created_at.toISOString(),
    };
  }

  /**
   * Short-lived pre-signed GET URL of the original file, for streaming. The
   * storage serves `Range` requests on it, so the API never relays bytes.
   */
  async getStreamUrl(code: string): Promise<string> {
    const video = await this.findPublicByCode(code);
    return this.storageService.presignGetObject(video.storage_key, {
      signer: 'public',
      ttlSeconds: this.storage.videoUrlTtlSeconds,
    });
  }

  /**
   * Short-lived pre-signed GET URL of the original file that the storage
   * serves as an attachment named after `original_filename`. Any status but
   * `draft` has the original file in the storage.
   */
  async getDownloadUrl(code: string, userId: string): Promise<string> {
    const video = await this.findOwnedByCode(code, userId);
    if (video.processing_status === VideoProcessingStatus.DRAFT) {
      throw new UploadNotCompletedException();
    }
    return this.storageService.presignGetObject(video.storage_key, {
      signer: 'public',
      ttlSeconds: this.storage.videoUrlTtlSeconds,
      contentDisposition: attachmentDisposition(video.original_filename),
    });
  }

  findById(id: string): Promise<Video | null> {
    return this.videos.findOneBy({ id });
  }

  /**
   * Records the processing result and moves the video to `ready` in a single
   * update. Only a video still in `processing` is changed; returns whether it
   * was.
   */
  async markReady(id: string, metadata: VideoMetadata): Promise<boolean> {
    const result = await this.videos.update(
      { id, processing_status: VideoProcessingStatus.PROCESSING },
      {
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        thumbnail_key: metadata.thumbnailKey,
        processing_status: VideoProcessingStatus.READY,
      },
    );
    return Boolean(result.affected);
  }

  /**
   * Moves the video to `failed` with `reason`. Only a video still in
   * `processing` is changed, so an earlier, more specific reason is never
   * overwritten; returns whether it was.
   */
  async markFailed(id: string, reason: VideoFailureReason): Promise<boolean> {
    const result = await this.videos.update(
      { id, processing_status: VideoProcessingStatus.PROCESSING },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_reason: reason,
      },
    );
    return Boolean(result.affected);
  }

  async getUploadState(
    code: string,
    userId: string,
  ): Promise<UploadStateResponseDto> {
    const video = await this.findOwnedByCode(code, userId);
    if (
      video.processing_status !== VideoProcessingStatus.DRAFT ||
      !video.upload_id
    ) {
      return {
        code: video.code,
        processing_status: video.processing_status,
        upload: null,
      };
    }

    const uploadedParts = await this.storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    const received = new Set(uploadedParts.map((part) => part.partNumber));
    const partCount = this.partCountFor(video.size_bytes);
    const missing = Array.from({ length: partCount }, (_, i) => i + 1).filter(
      (partNumber) => !received.has(partNumber),
    );

    const ttlSeconds = this.upload.urlTtlSeconds;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const partUrls =
      missing.length > 0
        ? await this.storageService.presignUploadParts(
            video.storage_key,
            video.upload_id,
            missing,
            ttlSeconds,
          )
        : [];

    return {
      code: video.code,
      processing_status: video.processing_status,
      upload: {
        part_size_bytes: this.upload.partSizeBytes,
        part_count: partCount,
        expires_at: expiresAt.toISOString(),
        uploaded_parts: uploadedParts
          .sort((a, b) => a.partNumber - b.partNumber)
          .map((part) => ({
            part_number: part.partNumber,
            etag: part.etag,
            size_bytes: part.sizeBytes,
          })),
        part_urls: partUrls.map((part) => ({
          part_number: part.partNumber,
          url: part.url,
        })),
      },
    };
  }

  /**
   * Completes the multipart upload, checks the real size and moves the video
   * to `processing`, publishing the job only after that update commits.
   * Idempotent while `processing` (re-enqueues with the same `jobId`), and a
   * draft whose multipart was already completed in the storage (interrupted
   * completion) is reconciled through `HeadObject`.
   */
  async completeUpload(
    code: string,
    userId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwnedByCode(code, userId);

    if (video.processing_status === VideoProcessingStatus.DRAFT) {
      await this.assembleUpload(video, dto);
      const moved = await this.videos.update(
        { id: video.id, processing_status: VideoProcessingStatus.DRAFT },
        {
          processing_status: VideoProcessingStatus.PROCESSING,
          upload_id: null,
        },
      );
      if (!moved.affected) {
        // A concurrent completion changed the status first.
        await this.assertStillProcessing(video.id);
      }
    } else if (video.processing_status !== VideoProcessingStatus.PROCESSING) {
      throw new UploadAlreadyCompletedException();
    }

    await this.enqueueProcessing(video.id);
    return { code: video.code, processing_status: 'processing' };
  }

  /**
   * Turns the uploaded parts into the final object and checks its size. On a
   * size mismatch the object is deleted and the video marked `failed`.
   */
  private async assembleUpload(
    video: Video,
    dto: CompleteUploadDto,
  ): Promise<void> {
    // S3 assembles any ascending subset of parts, so a missing part would only
    // surface later as a size mismatch: require exactly parts 1..part_count.
    const partCount = this.partCountFor(video.size_bytes);
    const listed = new Set(dto.parts.map((part) => part.part_number));
    if (
      listed.size !== partCount ||
      dto.parts.some((part) => part.part_number > partCount)
    ) {
      throw new UploadIncompleteException();
    }

    if (video.upload_id) {
      try {
        await this.storageService.completeMultipartUpload(
          video.storage_key,
          video.upload_id,
          dto.parts.map((part) => ({
            partNumber: part.part_number,
            etag: part.etag,
          })),
        );
      } catch (err) {
        if (err instanceof StorageInvalidPartsError) {
          throw new UploadIncompleteException();
        }
        // NoSuchUpload: the multipart may already be completed; the HeadObject
        // below decides.
        if (!(err instanceof StorageNoSuchUploadError)) {
          throw err;
        }
      }
    }

    const head = await this.storageService.headObject(video.storage_key);
    if (!head) {
      throw new UploadIncompleteException();
    }
    if (head.sizeBytes !== video.size_bytes) {
      await this.storageService.deleteObject(video.storage_key);
      await this.videos.update(
        { id: video.id },
        {
          processing_status: VideoProcessingStatus.FAILED,
          failure_reason: SIZE_MISMATCH_FAILURE_REASON,
          upload_id: null,
        },
      );
      throw new UploadSizeMismatchException(video.size_bytes, head.sizeBytes);
    }
  }

  private async assertStillProcessing(videoId: string): Promise<void> {
    const current = await this.videos.findOneByOrFail({ id: videoId });
    if (current.processing_status !== VideoProcessingStatus.PROCESSING) {
      throw new UploadAlreadyCompletedException();
    }
  }

  private async enqueueProcessing(videoId: string): Promise<void> {
    await this.processingQueue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId },
    );
  }

  private partCountFor(sizeBytes: number): number {
    return Math.ceil(sizeBytes / this.upload.partSizeBytes);
  }

  private async insertWithUniqueCode(
    fields: Omit<Partial<Video>, 'code'>,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      const video = this.videos.create({
        ...fields,
        code: generateVideoCode(),
      });
      try {
        await this.videos.insert(video);
        return video;
      } catch (err) {
        if (!isCodeUniqueViolation(err) || attempt >= MAX_CODE_ATTEMPTS) {
          throw err;
        }
      }
    }
  }
}
