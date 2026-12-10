import { Injectable } from '@nestjs/common';
import { OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { CaregiverInvitationService } from '../services/caregiver-invitation.service';
import { KINSHIP_POLL_JOB, KINSHIP_REFERRAL_QUEUE } from './queue.constants';

@Injectable()
@Processor(KINSHIP_REFERRAL_QUEUE)
export class KinshipReferralProcessor {
  constructor(
    private readonly caregiverInvitationService: CaregiverInvitationService,
    @InjectPinoLogger(KinshipReferralProcessor.name)
    private readonly logger: PinoLogger,
  ) {}

  @Process(KINSHIP_POLL_JOB)
  async handlePoll(job: Job): Promise<void> {
    this.logger.info({ jobId: job.id }, 'Processing Kinship referral poll');
    await this.caregiverInvitationService.pollKinshipReferrals();
    this.logger.info({ jobId: job.id }, 'Kinship referral poll complete');
  }

  @OnQueueFailed()
  onFailed(job: Job, error: Error) {
    this.logger.error(
      { jobId: job.id, name: job.name, error: error.message },
      'Kinship referral poll job failed',
    );
  }
}
