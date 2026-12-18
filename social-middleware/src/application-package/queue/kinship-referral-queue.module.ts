import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bull';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { KinshipReferralQueueService } from './kinship-referral-queue.service';
import { KINSHIP_REFERRAL_QUEUE } from './queue.constants';

@Module({
  imports: [
    BullModule.registerQueueAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      name: KINSHIP_REFERRAL_QUEUE,
      useFactory: (configService: ConfigService) => ({
        redis: {
          host: configService.get<string>('REDIS_HOST'),
          port: Number(configService.get<string>('REDIS_PORT')),
          password: configService.get<string>('REDIS_PASSWORD'),
          maxRetriesPerRequest: null,
          enableReadyCheck: false,
          retryStrategy: (times) => Math.min(times * 50, 2000),
        },
        defaultJobOptions: {
          attempts: 1, // the next cron tick is the retry
          // Must be `true` (not a count): the fixed jobId has to be freed as
          // soon as the job finishes, or the next poll would never be added.
          removeOnComplete: true,
          removeOnFail: true,
        },
      }),
    }),
  ],
  providers: [KinshipReferralQueueService],
  exports: [KinshipReferralQueueService, BullModule],
})
export class KinshipReferralQueueModule {}
