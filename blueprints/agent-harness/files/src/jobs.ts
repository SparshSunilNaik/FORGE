import { Backups } from '@forge-foundation/backup';
import { defineJob } from '@forge-foundation/jobs';
import { z } from 'zod';
import { Agent } from './agent.ts';
import type { JobFactory } from './forge/jobs.ts';

/**
 * Background jobs. A job can run more than once, for example after a crash. Runs keep their
 * progress in the database, so running one again continues it.
 */
export const jobs: JobFactory = ({ get }) => [
  defineJob({
    type: 'agent.run',
    payload: z.strictObject({ runId: z.string() }),
    maxAttempts: 4,
    timeoutMs: 30 * 60_000,
    handler: ({ runId }, { signal, attempt, log }) => get(Agent).advance(runId, { signal, attempt, log }),
  }),
  defineJob({ type: 'agent.reconcile', payload: z.strictObject({}), maxAttempts: 1, handler: () => get(Agent).reconcile() }),
  defineJob({ type: 'maintenance.backup', payload: z.strictObject({}), handler: async () => ({ path: (await get(Backups).create()).path }) }),
];
