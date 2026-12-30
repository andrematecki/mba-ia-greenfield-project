import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import queueConfig from '../config/queue.config';

@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [queueConfig.KEY],
      useFactory: (queue: ConfigType<typeof queueConfig>) => ({
        connection: { host: queue.host, port: queue.port },
        // Every BullMQ key lives under this prefix, which isolates the test
        // queues (`.env.test`) from the dev ones in the same Valkey.
        prefix: queue.prefix,
      }),
    }),
  ],
})
export class QueueModule {}
