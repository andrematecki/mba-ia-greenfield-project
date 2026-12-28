import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  UnsupportedVideoFormatException,
  UploadTooLargeException,
  VideoAccessDeniedException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import uploadConfig from '../config/upload.config';
import { videoOriginalKey } from '../storage/storage.keys';
import { StorageService } from '../storage/storage.service';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import { generateVideoCode, VIDEO_CODE_PATTERN } from './video-code.util';

// Closed list of accepted formats: extension → the only MIME it may declare.
const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
};

const TITLE_MAX_LENGTH = 100;
const MAX_CODE_ATTEMPTS = 5;
const PG_UNIQUE_VIOLATION = '23505';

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

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @Inject(uploadConfig.KEY)
    private readonly upload: ConfigType<typeof uploadConfig>,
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
