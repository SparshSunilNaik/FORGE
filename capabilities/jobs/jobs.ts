import { capabilityKey, defineCapability, type Capability, type CapabilityContext } from '@forge-foundation/core';
import { Jobs, jobMigrations, jobsCapability, type JobDefinition } from '@forge-foundation/jobs';
import { z } from 'zod';
import { jobs } from '../jobs.ts';

export const settings = z
  .strictObject({
    concurrency: z.number().int().min(1).max(64).default(4),
    /** How long the jobs of a crashed worker wait before they run again. */
    leaseSeconds: z.number().min(5).default(30),
    /** How long shutdown waits for running jobs. */
    drainSeconds: z.number().min(0).default(5),
  })
  .prefault({});

export const migrations = [jobMigrations];

/** Require this to be sure that every job type in src/jobs.ts is known. */
export const JobTypes = capabilityKey<string[]>('app.jobs');

/** Look services up inside handlers: they run only once the whole application is ready. */
export type JobFactory = (context: CapabilityContext) => JobDefinition<any>[];

export function create(all: { jobs: z.output<typeof settings> }): Capability<any>[] {
  const { concurrency, leaseSeconds, drainSeconds } = all.jobs;
  return [
    jobsCapability({ concurrency, leaseMs: leaseSeconds * 1000, drainMs: drainSeconds * 1000 }),
    defineCapability({
      key: JobTypes,
      version: '1.0.0',
      description: 'Job types defined in src/jobs.ts',
      requires: [Jobs],
      setup: (context) => {
        const { queue } = context.get(Jobs);
        for (const definition of jobs(context)) queue.register(definition);
        return queue.types;
      },
    }),
  ];
}
