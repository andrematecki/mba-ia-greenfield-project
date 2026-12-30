import { IsInt, IsString, Length, Min } from 'class-validator';

/**
 * Only the shape is validated here (VALIDATION_ERROR). Format (extension +
 * MIME) and the size limit are domain rules enforced by VideosService.
 */
export class CreateVideoDto {
  /** Original file name, including the `.mp4` or `.webm` extension. */
  @IsString()
  @Length(1, 255)
  filename: string;

  /** MIME type: `video/mp4` or `video/webm`, matching the extension. */
  @IsString()
  content_type: string;

  /** Total file size in bytes, up to `UPLOAD_MAX_BYTES`. */
  @IsInt()
  @Min(1)
  size_bytes: number;
}
