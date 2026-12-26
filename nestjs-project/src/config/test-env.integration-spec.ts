import { parse } from 'dotenv';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import storageConfig from './storage.config';
import queueConfig from './queue.config';

const devEnv = parse(readFileSync(resolve(__dirname, '../../.env')));

describe('test/setup-env.ts — .env.test overrides inside the Jest process', () => {
  it('should resolve the test bucket, public endpoint, queue prefix and URL TTL from .env.test', () => {
    expect(process.env.S3_BUCKET).toBe('streamtube-test');
    expect(process.env.S3_PUBLIC_ENDPOINT).toBe('http://minio:9000');
    expect(process.env.QUEUE_PREFIX).toBe('streamtube-test');
    expect(process.env.VIDEO_URL_TTL_SECONDS).toBe('2');
  });

  it('should keep the dev values in .env, so outside Jest the same variables resolve differently', () => {
    expect(devEnv.S3_BUCKET).toBe('streamtube');
    expect(devEnv.S3_PUBLIC_ENDPOINT).toBe('http://localhost:9000');
    expect(devEnv.QUEUE_PREFIX).not.toBe(process.env.QUEUE_PREFIX);
    expect(devEnv.VIDEO_URL_TTL_SECONDS).not.toBe('2');
  });

  it('should still load the non-overridden keys from .env', () => {
    expect(process.env.S3_ENDPOINT).toBe(devEnv.S3_ENDPOINT);
    expect(process.env.DB_HOST).toBe(devEnv.DB_HOST);
  });

  it('should expose the overridden values through the typed storage and queue namespaces', () => {
    const storage = storageConfig();
    const queue = queueConfig();

    expect(storage.bucket).toBe('streamtube-test');
    expect(storage.publicEndpoint).toBe('http://minio:9000');
    expect(storage.videoUrlTtlSeconds).toBe(2);
    expect(storage.forcePathStyle).toBe(true);
    expect(typeof storage.forcePathStyle).toBe('boolean');
    expect(queue.prefix).toBe('streamtube-test');
  });
});
