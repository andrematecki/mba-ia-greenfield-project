import type { Queue } from 'bullmq';

/**
 * Removes every job and key of `queue`, refusing any queue whose prefix is not
 * the test one from `.env.test` so a missing override never wipes dev jobs.
 */
export async function obliterateTestQueue(queue: Queue): Promise<void> {
  const prefix = queue.opts.prefix;
  if (!prefix || !prefix.endsWith('-test')) {
    throw new Error(
      `Refusing to obliterate queue "${queue.name}" with prefix "${prefix}": tests must use the test prefix from .env.test`,
    );
  }
  await queue.obliterate({ force: true });
}
