import { defineJob } from '@forge-foundation/jobs';
import { z } from 'zod';
import type { JobFactory } from './forge/jobs.ts';

/**
 * Your background jobs. A job can run more than once, for example after a crash, so use
 * `jobId` to make its effects safe to repeat.
 */
export const jobs: JobFactory = ({ logger }) => [
  defineJob({
    type: 'example.log',
    payload: z.strictObject({ message: z.string() }),
    handler: async ({ message }, { jobId }) => logger.info('Example job', { jobId, text: message }),
  }),
];
