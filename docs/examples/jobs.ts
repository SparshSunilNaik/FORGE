import { createApp } from '@forge-foundation/core';
import { Jobs, defineJob, jobMigrations, jobsCapability } from '@forge-foundation/jobs';
import { storageCapability } from '@forge-foundation/storage';
import { z } from 'zod';

const done = Promise.withResolvers<void>();
const app = createApp({
  name: 'example',
  version: '1.0.0',
  capabilities: [storageCapability({ path: ':memory:', migrations: [jobMigrations] }), jobsCapability({ concurrency: 2 })],
});
await app.start();

const { queue } = app.get(Jobs);
let tries = 0;
queue.register(
  defineJob({
    type: 'mail.send',
    payload: z.strictObject({ to: z.string() }),
    maxAttempts: 3,
    backoff: { baseMs: 10, maxMs: 100 },
    // This can run more than once for one job. Give `jobId` to the mail service, so that it sends once.
    handler: async ({ to }, { attempt }) => {
      tries++;
      if (attempt === 1) throw new Error('the mail service is busy');
      console.log(`sent to ${to} at attempt ${attempt}`);
      done.resolve();
      return { to };
    },
  }),
);

const first = await queue.enqueue('mail.send', { to: 'ann' }, { idempotencyKey: 'welcome:ann' });
const again = await queue.enqueue('mail.send', { to: 'ann' }, { idempotencyKey: 'welcome:ann' });
console.log('same job:', first.job.id === again.job.id);
await done.promise;
console.log(`${tries} tries`);
await app.stop();

// Output:
// same job: true
// sent to ann at attempt 2
// 2 tries
