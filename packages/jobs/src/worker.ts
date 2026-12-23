import { ForgeError, errorMessage, isForgeError, parseWith, runWithContext, silentLogger, withTimeout, type Logger } from '@forge-foundation/core';
import type { JobQueue, Lease } from './queue.ts';

export interface JobWorkerOptions {
  queue: JobQueue;
  /** Jobs run at the same time. Default 4. */
  concurrency?: number;
  /** How often to look for work queued by other processes or due later. Default 1 s. */
  pollMs?: number;
  /** How long a crashed worker's jobs stay unavailable. Default 30 s. */
  leaseMs?: number;
  logger?: Logger;
}

type Stop = { reason: 'cancelled' | 'lease lost' | 'shutdown' };

export class JobWorker {
  readonly #queue: JobQueue;
  readonly #concurrency: number;
  readonly #pollMs: number;
  readonly #leaseMs: number;
  readonly #logger: Logger;
  readonly #running = new Map<string, { type: string; stop: (stop: Stop) => void; done: Promise<void> }>();
  #timer: NodeJS.Timeout | undefined;
  #unsubscribe: (() => void) | undefined;
  #active = false;
  #lastPollAt: number | undefined;

  constructor(options: JobWorkerOptions) {
    this.#queue = options.queue;
    this.#concurrency = options.concurrency ?? 4;
    this.#pollMs = options.pollMs ?? 1_000;
    this.#leaseMs = options.leaseMs ?? 30_000;
    this.#logger = options.logger ?? silentLogger;
  }

  get active(): number {
    return this.#running.size;
  }

  get healthy(): boolean {
    return this.#active && this.#lastPollAt !== undefined && Date.now() - this.#lastPollAt < this.#pollMs * 10 + 5_000;
  }

  start(): void {
    if (this.#active) return;
    this.#active = true;
    this.#unsubscribe = this.#queue.onWake(() => setImmediate(() => this.#tick()));
    this.#timer = setInterval(() => this.#tick(), this.#pollMs);
    this.#tick();
  }

  /**
   * Take no more work and let running jobs finish for up to `drainMs`. Then ask them to stop and
   * return them to the queue.
   */
  async stop(options: { drainMs?: number } = {}): Promise<void> {
    this.#active = false;
    clearInterval(this.#timer);
    this.#unsubscribe?.();
    const all = () => Promise.all([...this.#running.values()].map((run) => run.done));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([all(), new Promise((resolve) => (timer = setTimeout(resolve, options.drainMs ?? 5_000)))]);
    clearTimeout(timer);
    for (const run of this.#running.values()) run.stop({ reason: 'shutdown' });
    await all();
  }

  #tick(): void {
    if (!this.#active) return;
    this.#lastPollAt = Date.now();
    try {
      this.#queue.enqueueScheduled();
      while (this.#active && this.#running.size < this.#concurrency) {
        const lease = this.#queue.claim(this.#openTypes(), this.#leaseMs);
        if (!lease) return;
        this.#begin(lease);
      }
    } catch (error) {
      // A busy database is normal under contention; the next poll tries again.
      this.#logger.warn('Could not look for jobs', { error });
    }
  }

  #openTypes(): string[] {
    const counts = new Map<string, number>();
    for (const { type } of this.#running.values()) counts.set(type, (counts.get(type) ?? 0) + 1);
    return this.#queue.types.filter((type) => (counts.get(type) ?? 0) < (this.#queue.definition(type).concurrency ?? Infinity));
  }

  #begin(lease: Lease): void {
    const controller = new AbortController();
    let stopped: Stop | undefined;
    const stop = (why: Stop) => {
      if (stopped) return;
      stopped = why;
      controller.abort(new ForgeError('CANCELLED', `The job was stopped: ${why.reason}.`, { category: 'cancelled' }));
    };
    const done = this.#run(lease, controller.signal, () => stopped, stop)
      .catch((error) => this.#logger.error('Could not record a job outcome', { job: lease.job.id, error }))
      .finally(() => {
        this.#running.delete(lease.token);
        if (this.#active) setImmediate(() => this.#tick());
      });
    this.#running.set(lease.token, { type: lease.job.type, stop, done });
  }

  async #run(lease: Lease, signal: AbortSignal, stopped: () => Stop | undefined, stop: (why: Stop) => void): Promise<void> {
    const { job } = lease;
    const definition = this.#queue.definition(job.type);
    const heartbeat = setInterval(() => {
      try {
        const { held, cancelRequested } = this.#queue.renew(lease, this.#leaseMs);
        if (!held) stop({ reason: 'lease lost' });
        else if (cancelRequested) stop({ reason: 'cancelled' });
      } catch (error) {
        this.#logger.warn('Could not renew a job lease', { job: job.id, error });
      }
    }, Math.max(50, this.#leaseMs / 3));
    const offCancel = this.#queue.onCancel(job.id, () => stop({ reason: 'cancelled' }));
    try {
      const result = await runWithContext({ correlationId: job.correlationId }, () =>
        withTimeout(
          definition.timeoutMs ?? 300_000,
          async (inner) => {
            const payload = parseWith(definition.payload, job.payload, `Payload for "${job.type}"`, 'JOB_PAYLOAD_INVALID');
            const value = await definition.handler(payload, {
              signal: inner,
              jobId: job.id,
              attempt: job.attempts,
              correlationId: job.correlationId,
              log: (message) => this.#queue.appendLog(lease, message),
            });
            // Fail here, inside the attempt, if the result cannot be stored.
            JSON.stringify(value ?? null);
            return value;
          },
          { signal, error: () => new ForgeError('JOB_TIMEOUT', 'The job took too long.', { category: 'timeout', retryable: true }) },
        ),
      );
      if (!this.#queue.settle(lease, { kind: 'succeeded', result })) this.#logger.warn('Discarded the result of a job whose lease was lost', { job: job.id });
    } catch (error) {
      this.#fail(lease, error, stopped());
    } finally {
      clearInterval(heartbeat);
      offCancel();
    }
  }

  #fail(lease: Lease, error: unknown, stopped: Stop | undefined): void {
    const { job } = lease;
    if (stopped?.reason === 'lease lost') return;
    if (stopped?.reason === 'cancelled') return void this.#queue.settle(lease, { kind: 'cancelled' });
    if (stopped?.reason === 'shutdown') return void this.#queue.settle(lease, { kind: 'released' });
    const definition = this.#queue.definition(job.type);
    const { baseMs, maxMs } = definition.backoff ?? { baseMs: 1_000, maxMs: 60_000 };
    // Bad input and refusals will not improve with time.
    const permanent = isForgeError(error) && !error.retryable && ['validation', 'forbidden', 'unauthenticated', 'not_found'].includes(error.category);
    const again = !permanent && job.attempts < job.maxAttempts;
    const delay = Math.min(maxMs, baseMs * 2 ** (job.attempts - 1)) * (1 + Math.random() * 0.2);
    this.#queue.settle(lease, {
      kind: 'failed',
      code: isForgeError(error) ? error.code : 'JOB_FAILED',
      message: errorMessage(error),
      retryAt: again ? Math.round(this.#queue.now() + delay) : undefined,
    });
    this.#logger.warn('Job attempt failed', { job: job.id, type: job.type, attempt: job.attempts, willRetry: again, error });
  }
}
