export class PresignedPartUrlDto {
  part_number: number;
  /** Pre-signed `PUT` URL for this part. */
  url: string;
}

export class CreateVideoUploadDto {
  part_size_bytes: number;
  /** `ceil(size_bytes / part_size_bytes)`. */
  part_count: number;
  /** ISO-8601 expiration of the part URLs. */
  expires_at: string;
  part_urls: PresignedPartUrlDto[];
}

export class CreateVideoResponseDto {
  /** Public 11-char video code. */
  code: string;
  title: string;
  /** Always `draft` right after the pre-registration. */
  processing_status: 'draft';
  upload: CreateVideoUploadDto;
}
