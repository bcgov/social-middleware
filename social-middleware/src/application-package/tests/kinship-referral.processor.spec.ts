import { Test, TestingModule } from '@nestjs/testing';
import { Job } from 'bull';
import { KinshipReferralProcessor } from '../queue/kinship-referral.processor';
import { CaregiverInvitationService } from '../services/caregiver-invitation.service';

const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  setContext: jest.fn(),
};

describe('KinshipReferralProcessor', () => {
  let processor: KinshipReferralProcessor;

  const mockCaregiverInvitationService = { pollKinshipReferrals: jest.fn() };
  const job = { id: 'kinship-poll', name: 'kinship-poll' } as Job;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        KinshipReferralProcessor,
        {
          provide: CaregiverInvitationService,
          useValue: mockCaregiverInvitationService,
        },
        {
          provide: 'PinoLogger:KinshipReferralProcessor',
          useValue: mockLogger,
        },
      ],
    }).compile();

    processor = module.get(KinshipReferralProcessor);
  });

  it('runs the Kinship referral poll', async () => {
    await processor.handlePoll(job);

    expect(
      mockCaregiverInvitationService.pollKinshipReferrals,
    ).toHaveBeenCalledTimes(1);
  });

  it('propagates errors so Bull marks the job failed (and frees the jobId)', async () => {
    mockCaregiverInvitationService.pollKinshipReferrals.mockRejectedValue(
      new Error('boom'),
    );

    await expect(processor.handlePoll(job)).rejects.toThrow('boom');
  });

  it('logs failed jobs', () => {
    processor.onFailed(job, new Error('boom'));

    expect(mockLogger.error).toHaveBeenCalled();
  });
});
