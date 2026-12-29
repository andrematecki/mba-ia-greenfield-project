import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker/worker.module';

/**
 * Second entrypoint of the codebase: a standalone application context (no HTTP
 * server) that consumes the `video-processing` queue. Shutdown hooks close the
 * BullMQ worker on SIGTERM/SIGINT, so `docker compose stop` exits cleanly.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  new Logger('Worker').log('Video worker started');
}

void bootstrap();
