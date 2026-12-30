import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';

export const PROCESS_VIDEO_JOB = 'process-video';

export type ProcessVideoJobData = { videoId: string };

/**
 * `jobId` is set per job (`jobId = videoId`). Removed jobs stop counting as
 * duplicates, so the worker's `processing_status` guard is the second
 * idempotency barrier.
 */
export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
  removeOnComplete: true,
  removeOnFail: false,
} as const satisfies JobsOptions;
