import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { Storage } from '@forge-foundation/storage';
import { JobQueue } from './queue.ts';
import { JobWorker, type JobWorkerOptions } from './worker.ts';
import { VERSION } from './version.ts';

export * from './queue.ts';
export * from './worker.ts';
export { VERSION };

export interface JobsService {
  queue: JobQueue;
  worker: JobWorker;
}

export const Jobs = capabilityKey<JobsService>('jobs');

export interface JobsCapabilityOptions extends Omit<JobWorkerOptions, 'queue' | 'logger'> {
  drainMs?: number;
}

/**
 * Register job types with `queue.register` during the setup of capabilities that require this
 * one. The worker begins when the application is ready, so every type is known by then.
 */
export function jobsCapability(options: JobsCapabilityOptions = {}): Capability<JobsService> {
  let unsubscribe: (() => void) | undefined;
  return defineCapability({
    key: Jobs,
    version: VERSION,
    description: 'Durable background jobs',
    requires: [Storage],
    setup: ({ get, logger, clock }) => {
      const queue = new JobQueue({ db: get(Storage), clock });
      return { queue, worker: new JobWorker({ ...options, queue, logger }) };
    },
    start: ({ worker }, { events }) => {
      unsubscribe = events.on('app.ready', () => worker.start());
    },
    stop: async ({ worker }) => {
      unsubscribe?.();
      await worker.stop(options.drainMs === undefined ? {} : { drainMs: options.drainMs });
    },
    health: async ({ queue, worker }) => {
      const stats = await queue.stats();
      return {
        status: !worker.healthy ? 'failed' : stats.dead > 0 ? 'degraded' : 'ok',
        ...(worker.healthy ? (stats.dead > 0 ? { detail: `${stats.dead} jobs gave up` } : {}) : { detail: 'The worker is not running' }),
        data: { ...stats, active: worker.active },
      };
    },
  });
}
