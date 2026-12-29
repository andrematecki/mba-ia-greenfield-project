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

/**
 * ffprobe/ffmpeg did not finish in time (e.g. a stalled read from the
 * storage). Not a content error: the job is retried.
 */
export class MediaTimeoutError extends Error {
  constructor(command: string, timeoutMs: number) {
    super(`${command} did not finish within ${timeoutMs} ms`);
    this.name = 'MediaTimeoutError';
  }
}
