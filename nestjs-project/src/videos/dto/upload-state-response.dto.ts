import { VideoProcessingStatus } from '../entities/video.entity';
import { PresignedPartUrlDto } from './create-video-response.dto';

export class UploadedPartDto {
  part_number: number;
  /** ETag returned by the storage for this part. */
  etag: string;
  size_bytes: number;
}

export class UploadStateDto {
  part_size_bytes: number;
  /** `ceil(size_bytes / part_size_bytes)`. */
  part_count: number;
  /** ISO-8601 expiration of the new part URLs. */
  expires_at: string;
  /** Parts already received by the storage. */
  uploaded_parts: UploadedPartDto[];
  /** New pre-signed `PUT` URLs, only for the parts still missing. */
  part_urls: PresignedPartUrlDto[];
}

export class UploadStateResponseDto {
  /** Public 11-char video code. */
  code: string;
  processing_status: VideoProcessingStatus;
  /** `null` when `processing_status` is not `draft`. */
  upload: UploadStateDto | null;
}
