/**
 * Values written to `videos.failure_reason`. They describe why a video ended
 * `failed`; they are not HTTP error codes.
 */
export enum VideoFailureReason {
  /** Completion: the assembled object size differs from `size_bytes`. */
  SIZE_MISMATCH = 'SIZE_MISMATCH',
  /** Worker: container or codecs outside the closed list. */
  UNSUPPORTED_FORMAT = 'UNSUPPORTED_FORMAT',
  /** Worker: ffprobe failed or found no video stream. */
  PROBE_FAILED = 'PROBE_FAILED',
  /** Worker: ffmpeg did not produce the thumbnail frame. */
  THUMBNAIL_FAILED = 'THUMBNAIL_FAILED',
  /** Worker: last attempt failed on a transient error (storage, I/O). */
  PROCESSING_ERROR = 'PROCESSING_ERROR',
}
