import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ForgeError, sleep } from '@forge-foundation/core';
import { JobQueue, JobWorker, defineJob, jobMigrations, type JobContext } from '@forge-foundation/jobs';
import { ManualClock, onCleanup, tempDir, testDatabase, waitFor } from '@forge-foundation/testing';
import { z } from 'zod';

function setup(t: TestContext, path?: string) {
  const db = testDatabase(t, [jobMigrations], path);
  const queue = new JobQueue({ db });
  const workers: JobWorker[] = [];
  const work = (options: Partial<ConstructorParameters<typeof JobWorker>[0]> = {}) => {
    const worker = new JobWorker({ queue, pollMs: 10, ...options });
    workers.push(worker);
    worker.start();
    return worker;
  };
  onCleanup(t, async () => void (await Promise.all(workers.map((worker) => worker.stop({ drainMs: 0 })))));
  const settled = (id: string) => waitFor(async () => { const job = await queue.get(id); return ['succeeded', 'dead', 'cancelled'].includes(job.status) && job; }, { what: `job ${id}` });
  return { db, queue, work, settled };
}
const job = (handler: (payload: { n: number }, context: JobContext) => Promise<unknown>, extra = {}) =>
  defineJob({ type: 'test', payload: z.object({ n: z.number() }), backoff: { baseMs: 1, maxMs: 5 }, handler, ...extra });

test('a job runs with its payload, stores its result and keeps a log', async (t) => {
  const { queue, work, settled } = setup(t);
  queue.register(job(async ({ n }, { log, correlationId }) => (log('working with Bearer abcdefghijklmnop'), { doubled: n * 2, correlationId })));
  const { job: created } = await queue.enqueue('test', { n: 21 }, { correlationId: 'cor_j' });
  work();
  const done = await settled(created.id);
  assert.deepEqual(done.result, { doubled: 42, correlationId: 'cor_j' });
  const logs = await queue.logs(created.id);
  assert.deepEqual(logs.map((entry) => entry.event), ['enqueued', 'started', 'log', 'succeeded']);
  assert.ok(!JSON.stringify(logs).includes('abcdefghijklmnop'));
});

test('failures retry with backoff up to the limit, then the job is dead and can be retried by hand', async (t) => {
  const { queue, work, settled } = setup(t);
  let calls = 0;
  queue.register(job(async () => { if (++calls < 5) throw new Error('flaky'); return 'ok'; }));
  const { job: created } = await queue.enqueue('test', { n: 1 });
  work();
  const dead = await settled(created.id);
  assert.deepEqual([dead.status, dead.attempts, calls, dead.lastError?.message], ['dead', 3, 3, 'flaky']);
  await assert.rejects(queue.cancel(created.id), { code: 'JOB_STATE' });
  await queue.retry(created.id);
  await waitFor(async () => (await queue.get(created.id)).status === 'succeeded');
  assert.equal(calls, 5);
});

test('errors that cannot improve are not retried', async (t) => {
  const { queue, work, settled } = setup(t);
  let calls = 0;
  queue.register(job(async () => { calls++; throw new ForgeError('NOPE', 'forbidden', { category: 'forbidden' }); }));
  const { job: created } = await queue.enqueue('test', { n: 1 });
  work();
  assert.equal((await settled(created.id)).status, 'dead');
  assert.equal(calls, 1);
});

test('invalid payloads and unknown types are refused when enqueueing', async (t) => {
  const { queue } = setup(t);
  queue.register(job(async () => 1));
  await assert.rejects(queue.enqueue('test', { n: 'x' }), { code: 'JOB_PAYLOAD_INVALID' });
  await assert.rejects(queue.enqueue('other', {}), { code: 'JOB_TYPE_UNKNOWN' });
});

test('idempotency keys prevent duplicate jobs, not different ones', async (t) => {
  const { queue } = setup(t);
  queue.register(job(async () => 1));
  const results = await Promise.all(Array.from({ length: 10 }, () => queue.enqueue('test', { n: 1 }, { idempotencyKey: 'k' })));
  assert.equal(new Set(results.map((result) => result.job.id)).size, 1);
  assert.equal(results.filter((result) => !result.deduplicated).length, 1);
  await assert.rejects(queue.enqueue('test', { n: 2 }, { idempotencyKey: 'k' }), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('delay, priority and concurrency limits are respected', async (t) => {
  const clock = new ManualClock();
  const queue = new JobQueue({ db: testDatabase(t, [jobMigrations]), clock });
  queue.register(job(async () => 1));
  await queue.enqueue('test', { n: 1 }, { delayMs: 1000 });
  assert.equal(queue.claim(['test'], 100), undefined);
  await queue.enqueue('test', { n: 2 });
  await queue.enqueue('test', { n: 3 }, { priority: 5 });
  clock.advance(1000);
  const order = [1, 2, 3].map(() => (queue.claim(['test'], 100)!.job.payload as { n: number }).n);
  assert.deepEqual(order, [3, 2, 1]);

  const live = setup(t);
  let [now, peak] = [0, 0];
  live.queue.register(job(async () => { peak = Math.max(peak, ++now); await sleep(10); now--; }, { concurrency: 2 }));
  const ids = await Promise.all([1, 2, 3, 4, 5, 6].map(async (n) => (await live.queue.enqueue('test', { n })).job.id));
  live.work({ concurrency: 5 });
  await Promise.all(ids.map(live.settled));
  assert.equal(peak, 2);
});

test('cancelling stops queued jobs at once and running ones through their signal', async (t) => {
  const { queue, work, settled } = setup(t);
  let aborted = false;
  queue.register(job((_, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }))));
  const queued = await queue.enqueue('test', { n: 1 }, { delayMs: 60_000 });
  assert.equal((await queue.cancel(queued.job.id)).status, 'cancelled');
  const running = await queue.enqueue('test', { n: 2 });
  work();
  await waitFor(async () => (await queue.get(running.job.id)).status === 'running');
  await queue.cancel(running.job.id);
  assert.equal((await settled(running.job.id)).status, 'cancelled');
  assert.ok(aborted);
});

test('a timeout counts as a failed attempt', async (t) => {
  const { queue, work, settled } = setup(t);
  queue.register(job(() => new Promise(() => {}), { timeoutMs: 15, maxAttempts: 2 }));
  const { job: created } = await queue.enqueue('test', { n: 1 });
  work();
  const dead = await settled(created.id);
  assert.deepEqual([dead.status, dead.attempts, dead.lastError?.code], ['dead', 2, 'JOB_TIMEOUT']);
});

test('shutdown lets short jobs finish and returns long ones to the queue without using an attempt', async (t) => {
  const { queue, work } = setup(t);
  queue.register(job(({ n }, { signal }) => (n === 1 ? sleep(20) : sleep(60_000, signal))));
  const short = (await queue.enqueue('test', { n: 1 })).job.id;
  const long = (await queue.enqueue('test', { n: 2 })).job.id;
  const worker = work();
  await waitFor(() => worker.active === 2);
  await worker.stop({ drainMs: 60 });
  assert.equal((await queue.get(short)).status, 'succeeded');
  const released = await queue.get(long);
  assert.deepEqual([released.status, released.attempts], ['queued', 0]);
});

test('a lost lease is reclaimed, and the late result of the first worker is discarded', async (t) => {
  const clock = new ManualClock();
  const queue = new JobQueue({ db: testDatabase(t, [jobMigrations]), clock });
  queue.register(job(async () => 1, { maxAttempts: 2 }));
  const { job: created } = await queue.enqueue('test', { n: 1 });
  const first = queue.claim(['test'], 100)!;
  assert.equal(queue.claim(['test'], 100), undefined, 'held');
  clock.advance(100);
  const second = queue.claim(['test'], 100)!;
  assert.equal(second.job.attempts, 2);
  assert.equal(queue.settle(first, { kind: 'succeeded', result: 'late' }), false);
  assert.equal(queue.renew(first, 100).held, false);
  clock.advance(100);
  assert.equal(queue.claim(['test'], 100), undefined);
  const dead = await queue.get(created.id);
  assert.deepEqual([dead.status, dead.lastError?.code], ['dead', 'LEASE_EXPIRED']);
});

test('a job interrupted by a killed worker process runs again elsewhere', async (t) => {
  const path = join(tempDir(t), 'jobs.db');
  const { queue, work, settled } = setup(t, path);
  queue.register(job(async (_, { attempt }) => `attempt ${attempt}`));
  const { job: created } = await queue.enqueue('test', { n: 1 });
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { openDatabase } from '@forge-foundation/storage';
    import { JobQueue, JobWorker } from '@forge-foundation/jobs';
    import { z } from 'zod';
    const queue = new JobQueue({ db: openDatabase({ path: ${JSON.stringify(path)} }) });
    queue.register({ type: 'test', payload: z.object({ n: z.number() }), handler: () => { console.log('running'); return new Promise(() => {}); } });
    new JobWorker({ queue, leaseMs: 400 }).start();`], { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'inherit'] });
  await once(child.stdout, 'data');
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal((await queue.get(created.id)).status, 'running');
  work();
  const done = await settled(created.id);
  assert.deepEqual([done.status, done.result], ['succeeded', 'attempt 2']);
  assert.ok((await queue.logs(created.id)).some((entry) => entry.event === 'lease expired'));
});

test('two workers never run one job at the same time', async (t) => {
  const { queue, work } = setup(t);
  const seen = new Map<number, number>();
  queue.register(job(async ({ n }) => { seen.set(n, (seen.get(n) ?? 0) + 1); await sleep(1); }));
  for (let n = 0; n < 60; n++) await queue.enqueue('test', { n });
  work();
  work();
  await waitFor(async () => (await queue.stats()).succeeded === 60);
  assert.ok([...seen.values()].every((count) => count === 1));
});

test('schedules survive restarts, update in place, and do not build a backlog', async (t) => {
  const clock = new ManualClock();
  const db = testDatabase(t, [jobMigrations]);
  const make = () => new JobQueue({ db, clock }).register(job(async () => 1));
  await make().schedule('tick', { type: 'test', payload: { n: 1 }, everyMs: 1000 });
  const queue = make();
  await queue.schedule('tick', { type: 'test', payload: { n: 1 }, everyMs: 1000 });
  queue.enqueueScheduled();
  assert.equal((await queue.list()).length, 0);
  clock.advance(5500);
  queue.enqueueScheduled();
  queue.enqueueScheduled();
  assert.equal((await queue.list()).length, 1);
  clock.advance(500);
  queue.enqueueScheduled();
  assert.equal((await queue.list()).length, 2, 'stays on its original rhythm');
  assert.ok(await queue.unschedule('tick'));
  await assert.rejects(queue.schedule('x', { type: 'test', payload: {}, everyMs: 1000 }), { code: 'JOB_PAYLOAD_INVALID' });
});

test('pruning keeps dead jobs unless asked', async (t) => {
  const { queue, work, settled } = setup(t);
  queue.register(job(async ({ n }) => { if (n === 2) throw new ForgeError('X', 'x', { category: 'validation' }); }));
  const ids = [(await queue.enqueue('test', { n: 1 })).job.id, (await queue.enqueue('test', { n: 2 })).job.id];
  work();
  await Promise.all(ids.map(settled));
  await sleep(2);
  assert.equal(await queue.prune({ olderThanMs: 0 }), 1);
  assert.equal(await queue.prune({ olderThanMs: 0, includeDead: true }), 1);
  assert.equal((await queue.list()).length, 0);
});
