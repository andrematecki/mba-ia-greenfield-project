/** ffprobe failed, returned unreadable output or found no video stream. */
export class MediaProbeError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'MediaProbeError';
  }
}

/** ffmpeg did not produce a thumbnail frame. */
export class MediaThumbnailError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'MediaThumbnailError';
  }
}
