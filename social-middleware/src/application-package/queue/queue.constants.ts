export const KINSHIP_REFERRAL_QUEUE = 'kinshipReferralQueue';
export const KINSHIP_POLL_JOB = 'kinship-poll';
// Fixed id: Bull ignores add() for a jobId that already exists, so concurrent
// cron ticks on multiple replicas collapse into one job.
export const KINSHIP_POLL_JOB_ID = 'kinship-poll';
