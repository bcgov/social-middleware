import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import {
  KINSHIP_POLL_JOB,
  KINSHIP_POLL_JOB_ID,
  KINSHIP_REFERRAL_QUEUE,
} from './queue.constants';

@Injectable()
export class KinshipReferralQueueService {
  constructor(
    @InjectQueue(KINSHIP_REFERRAL_QUEUE)
    private readonly kinshipReferralQueue: Queue,
    @InjectPinoLogger(KinshipReferralQueueService.name)
    private readonly logger: PinoLogger,
  ) {}

  /**
   * Enqueue a single Kinship referral poll across all replicas.
   *
   * The getJob() check is for logging and stale-job cleanup only; it is not
   * atomic. The guarantee comes from the fixed jobId: Bull's add() is a single
   * Redis script that returns without adding when the jobId already exists.
   */
  async enqueuePoll(): Promise<void> {
    const existing =
      await this.kinshipReferralQueue.getJob(KINSHIP_POLL_JOB_ID);

    if (existing) {
      const state = await existing.getState();

      if (state === 'completed' || state === 'failed') {
        // Shouldn't happen with removeOnComplete/removeOnFail = true, but a
        // leftover finished job would block the fixed jobId forever.
        this.logger.warn(
          { state },
          'Removing leftover Kinship referral poll job',
        );
        await existing.remove();
      } else {
        this.logger.info(
          { state },
          'Kinship referral poll already queued or active, skipping',
        );
        return;
      }
    }
    await this.kinshipReferralQueue.add(
      KINSHIP_POLL_JOB,
      {},
      {
        jobId: KINSHIP_POLL_JOB_ID,
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );

    // Both replicas may log this on the same tick; only one job exists.
    this.logger.info('Kinship referral poll enqueued');
  }
}
