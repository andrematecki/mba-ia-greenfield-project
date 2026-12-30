import { randomUUID } from 'crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import queueConfig from '../config/queue.config';
import { obliterateTestQueue } from '../test/queue';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../videos/video-processing.constants';
import { QueueModule } from './queue.module';

// Dev prefix from `.env`; the test process overrides it via `.env.test`.
const DEV_PREFIX = 'streamtube';

describe('QueueModule (integration)', () => {
  let module: TestingModule;
  let queue: Queue<ProcessVideoJobData>;
  // Raw client to inspect the keys BullMQ writes, independent of the queue.
  let redis: Redis;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
        BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
      ],
    }).compile();
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    await obliterateTestQueue(queue);
    const { host, port } = queueConfig();
    redis = new Redis({ host, port });
  });

  afterEach(async () => {
    await obliterateTestQueue(queue);
  });

  afterAll(async () => {
    redis.disconnect();
    await module.close();
  });

  async function keys(pattern: string): Promise<string[]> {
    return redis.keys(pattern);
  }

  it('should configure the queue with the test prefix from .env.test', () => {
    expect(queue.opts.prefix).toBe(process.env.QUEUE_PREFIX);
    expect(queue.opts.prefix).not.toBe(DEV_PREFIX);
  });

  it('should store the job keys under the test prefix and none under the dev prefix', async () => {
    const videoId = randomUUID();

    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId },
    );

    const testKeys = await keys(
      `${process.env.QUEUE_PREFIX}:${VIDEO_PROCESSING_QUEUE}:*`,
    );
    expect(testKeys).toContain(
      `${process.env.QUEUE_PREFIX}:${VIDEO_PROCESSING_QUEUE}:${videoId}`,
    );
    expect(
      await keys(`${DEV_PREFIX}:${VIDEO_PROCESSING_QUEUE}:${videoId}*`),
    ).toEqual([]);
  });

  it('should keep a single job when the same jobId is added twice', async () => {
    const videoId = randomUUID();
    const options = { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId };

    await queue.add(PROCESS_VIDEO_JOB, { videoId }, options);
    await queue.add(PROCESS_VIDEO_JOB, { videoId }, options);

    const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).toBe(videoId);
    expect(jobs[0].name).toBe(PROCESS_VIDEO_JOB);
    expect(jobs[0].data).toEqual({ videoId });
  });
});
