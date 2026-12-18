import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { ApplicationPackageQueueService } from '../queue/application-package-queue.service';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { KinshipReferralQueueService } from '../queue/kinship-referral-queue.service';

@Injectable()
export class ApplicationPackageSchedulerService {
  constructor(
    private readonly queueService: ApplicationPackageQueueService,
    private readonly kinshipReferralQueueService: KinshipReferralQueueService,
    private readonly configService: ConfigService,
    @InjectPinoLogger(ApplicationPackageSchedulerService.name)
    private readonly logger: PinoLogger,
  ) {}

  /**
   * Runs every 2 minutes to check for packages needing processing
   * Adjust the cron expression as needed
   */
  @Cron('*/2 * * * *') // every 2 minutes
  async scanForPackages() {
    this.logger.info('Cron job triggered: scanning for application packages');

    try {
      const result = await this.queueService.scanAndEnqueuePackages();

      this.logger.info(
        {
          completenessChecks: result.completenessChecks,
          submissions: result.submissions,
        },
        'Cron job completed successfully',
      );
    } catch (error) {
      this.logger.error({ error }, 'Cron job failed during package scan');
    }
  }

  /**
   * Fires on every replica; the queue's fixed jobId ensures only one
   * replica actually runs the poll per tick.
   */
  @Cron('*/2 * * * *')
  async pollKinshipReferrals() {
    if (this.configService.get<string>('TEST_KINSHIP') === 'false') {
      return;
    }
    this.logger.info('Cron job triggered: polling Kinship referral SRs');
    try {
      await this.kinshipReferralQueueService.enqueuePoll();
    } catch (error) {
      this.logger.error({ error }, 'Failed to enqueue Kinship referral poll');
    }
  }
}
