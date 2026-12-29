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
