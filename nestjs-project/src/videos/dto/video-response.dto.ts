export class VideoResponseDto {
  /** Public 11-char video code. */
  code: string;
  title: string;
  /** `null` when the container does not declare a duration. */
  duration_seconds: number | null;
  width: number;
  height: number;
  /** Short-lived pre-signed `GET` URL for the thumbnail (JPEG). */
  thumbnail_url: string;
  /** ISO-8601 creation timestamp. */
  created_at: string;
}
