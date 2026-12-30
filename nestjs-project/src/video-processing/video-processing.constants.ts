/**
 * Seconds into the video where the thumbnail search starts. Clamped to half
 * the duration so videos shorter than this still produce a frame.
 */
export const THUMBNAIL_OFFSET_SECONDS = 5;

/**
 * Frames the ffmpeg `thumbnail` filter analyses before picking the most
 * representative one. Frames are buffered before scaling, so this bounds the
 * filter's memory use.
 */
export const THUMBNAIL_CANDIDATE_FRAMES = 30;

/** Output width of the thumbnail; the height keeps the source aspect ratio. */
export const THUMBNAIL_WIDTH = 1280;

/**
 * Lifetime of the internal presigned URL ffprobe and ffmpeg read the original
 * from. Covers both reads of one attempt on a 10 GB file.
 */
export const SOURCE_URL_TTL_SECONDS = 3600;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

/**
 * Upper bound for one ffprobe/ffmpeg run. Both read only a few ranges of the
 * original, so a run this long means a stalled read, retried as transient.
 */
export const MEDIA_COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
