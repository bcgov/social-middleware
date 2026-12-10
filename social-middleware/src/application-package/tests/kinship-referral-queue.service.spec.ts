import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bull';
import { KinshipReferralQueueService } from '../queue/kinship-referral-queue.service';
import {
  KINSHIP_POLL_JOB,
  KINSHIP_POLL_JOB_ID,
  KINSHIP_REFERRAL_QUEUE,
} from '../queue/queue.constants';

const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  setContext: jest.fn(),
};

describe('KinshipReferralQueueService', () => {
  let service: KinshipReferralQueueService;

  const mockQueue = { getJob: jest.fn(), add: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        KinshipReferralQueueService,
        { provide: getQueueToken(KINSHIP_REFERRAL_QUEUE), useValue: mockQueue },
        {
          provide: 'PinoLogger:KinshipReferralQueueService',
          useValue: mockLogger,
        },
      ],
    }).compile();

    service = module.get(KinshipReferralQueueService);
  });

  it('adds the poll with a fixed jobId when none exists', async () => {
    mockQueue.getJob.mockResolvedValue(null);

    await service.enqueuePoll();

    expect(mockQueue.getJob).toHaveBeenCalledWith(KINSHIP_POLL_JOB_ID);
    expect(mockQueue.add).toHaveBeenCalledWith(
      KINSHIP_POLL_JOB,
      {},
      expect.objectContaining({
        jobId: KINSHIP_POLL_JOB_ID,
        removeOnComplete: true,
        removeOnFail: true,
      }),
    );
  });

  it.each(['waiting', 'active', 'delayed'])(
    'skips when a poll is already %s',
    async (state) => {
      mockQueue.getJob.mockResolvedValue({
        getState: jest.fn().mockResolvedValue(state),
        remove: jest.fn(),
      });

      await service.enqueuePoll();

      expect(mockQueue.add).not.toHaveBeenCalled();
    },
  );
  it.each(['completed', 'failed'])(
    'removes a leftover %s job and enqueues a new poll',
    async (state) => {
      const leftover = {
        getState: jest.fn().mockResolvedValue(state),
        remove: jest.fn(),
      };
      mockQueue.getJob.mockResolvedValue(leftover);

      await service.enqueuePoll();

      expect(leftover.remove).toHaveBeenCalled();
      expect(mockQueue.add).toHaveBeenCalledWith(
        KINSHIP_POLL_JOB,
        {},
        expect.objectContaining({ jobId: KINSHIP_POLL_JOB_ID }),
      );
    },
  );
});
