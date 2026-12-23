import {
  ForgeError,
  canonicalJson,
  correlationId,
  parseWith,
  randomId,
  redactString,
  systemClock,
  type Clock,
  type IdSource,
} from '@forge-foundation/core';
import type { MigrationSet, SqlValue, SqliteDatabase } from '@forge-foundation/storage';
import { z } from 'zod';

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'dead', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JobSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    status: z.enum(JOB_STATUSES),
    payload: z.unknown(),
    result: z.unknown().optional(),
    priority: z.number().int(),
    attempts: z.number().int(),
    maxAttempts: z.number().int(),
    runAt: z.string(),
    createdAt: z.string(),
    startedAt: z.string().optional(),
    finishedAt: z.string().optional(),
    idempotencyKey: z.string().optional(),
    correlationId: z.string(),
    cancelRequested: z.boolean(),
    lastError: z.object({ code: z.string(), message: z.string() }).optional(),
  })
  .meta({ id: 'Job', title: 'FORGE job' });
export type Job = z.infer<typeof JobSchema>;

export interface JobContext {
  /** Aborts on timeout, cancellation, lost lease and shutdown. */
  signal: AbortSignal;
  jobId: string;
  /** 1 on the first try. */
  attempt: number;
  correlationId: string;
  log(message: string): void;
}

export interface JobDefinition<P extends z.ZodType = z.ZodType> {
  type: string;
  payload: P;
  /** Including the first try. Default 3. */
  maxAttempts?: number;
  /** Wait between tries: `baseMs * 2^(attempt-1)` up to `maxMs`, with up to 20% jitter. */
  backoff?: { baseMs: number; maxMs: number };
  /** Default 5 minutes. */
  timeoutMs?: number;
  /** Most jobs of this type that one worker runs at once. */
  concurrency?: number;
  /**
   * May run more than once for the same job, for example after a crash. Make its effects
   * idempotent, using `jobId` as the key. The return value must be JSON.
   */
  handler(payload: z.output<P>, context: JobContext): Promise<unknown>;
}

export function defineJob<P extends z.ZodType>(definition: JobDefinition<P>): JobDefinition<P> {
  return definition;
}

export const jobMigrations: MigrationSet = {
  namespace: 'forge.jobs',
  migrations: [
    {
      version: 1,
      name: 'jobs',
      up: `CREATE TABLE forge_jobs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, status TEXT NOT NULL,
        payload TEXT NOT NULL, result TEXT, priority INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL,
        run_at INTEGER NOT NULL, created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
        idempotency_key TEXT, correlation_id TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0,
        lease_token TEXT, lease_expires_at INTEGER, error_code TEXT, error_message TEXT
      ) STRICT;
      CREATE UNIQUE INDEX forge_jobs_key ON forge_jobs (type, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE INDEX forge_jobs_ready ON forge_jobs (status, run_at);
      CREATE TABLE forge_job_logs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES forge_jobs (id) ON DELETE CASCADE,
        at INTEGER NOT NULL, attempt INTEGER NOT NULL, event TEXT NOT NULL, message TEXT
      ) STRICT;
      CREATE INDEX forge_job_logs_job ON forge_job_logs (job_id, seq);
      CREATE TABLE forge_job_schedules (
        name TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT NOT NULL, every_ms INTEGER NOT NULL, next_run_at INTEGER NOT NULL
      ) STRICT;`,
    },
  ],
};

interface JobRow {
  seq: number;
  id: string;
  type: string;
  status: JobStatus;
  payload: string;
  result: string | null;
  priority: number;
  attempts: number;
  max_attempts: number;
  run_at: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  idempotency_key: string | null;
  correlation_id: string;
  cancel_requested: number;
  lease_token: string | null;
  lease_expires_at: number | null;
  error_code: string | null;
  error_message: string | null;
}

const iso = (ms: number) => new Date(ms).toISOString();

const fromRow = (row: JobRow): Job => ({
  id: row.id,
  type: row.type,
  status: row.status,
  payload: JSON.parse(row.payload),
  ...(row.result === null ? {} : { result: JSON.parse(row.result) }),
  priority: row.priority,
  attempts: row.attempts,
  maxAttempts: row.max_attempts,
  runAt: iso(row.run_at),
  createdAt: iso(row.created_at),
  ...(row.started_at === null ? {} : { startedAt: iso(row.started_at) }),
  ...(row.finished_at === null ? {} : { finishedAt: iso(row.finished_at) }),
  ...(row.idempotency_key === null ? {} : { idempotencyKey: row.idempotency_key }),
  correlationId: row.correlation_id,
  cancelRequested: row.cancel_requested === 1,
  ...(row.error_code === null ? {} : { lastError: { code: row.error_code, message: row.error_message ?? '' } }),
});

export interface EnqueueOptions {
  runAt?: Date;
  delayMs?: number;
  /**
   * While a job of this type with this key exists, enqueueing returns it instead of adding another.
   * This prevents duplicate jobs. It does not prevent a job from running twice.
   */
  idempotencyKey?: string;
  /** Higher runs first. Default 0. */
  priority?: number;
  correlationId?: string;
}

export interface JobLogEntry {
  at: string;
  attempt: number;
  event: string;
  message?: string;
}

/** A claimed job. `token` proves the claim is still current. */
export interface Lease {
  job: Job;
  token: string;
}

/**
 * A durable queue in SQLite with at-least-once execution.
 *
 * A worker holds a lease while it runs a job and must keep renewing it. If the worker dies, the
 * lease runs out and another worker tries again. Results from a worker that lost its lease are
 * discarded, but its side effects cannot be.
 */
export class JobQueue {
  readonly #db: SqliteDatabase;
  readonly #clock: Clock;
  readonly #ids: IdSource;
  readonly #definitions = new Map<string, JobDefinition>();
  readonly #wakers = new Set<() => void>();
  readonly #cancelers = new Map<string, () => void>();

  constructor(options: { db: SqliteDatabase; clock?: Clock; ids?: IdSource }) {
    this.#db = options.db;
    this.#clock = options.clock ?? systemClock;
    this.#ids = options.ids ?? randomId;
  }

  register<P extends z.ZodType>(definition: JobDefinition<P>): this {
    if (this.#definitions.has(definition.type)) throw new ForgeError('JOB_TYPE_DUPLICATE', `Job type "${definition.type}" is already registered.`, { category: 'conflict' });
    if ((definition.maxAttempts ?? 3) < 1) throw new ForgeError('JOB_TYPE_INVALID', 'A job needs at least one attempt.', { category: 'validation' });
    this.#definitions.set(definition.type, definition as unknown as JobDefinition);
    return this;
  }

  definition(type: string): JobDefinition {
    const definition = this.#definitions.get(type);
    if (!definition) throw new ForgeError('JOB_TYPE_UNKNOWN', `No handler is registered for job type "${type}".`, { category: 'not_found' });
    return definition;
  }

  /** The job is durable once this resolves. */
  async enqueue(type: string, payload: unknown, options: EnqueueOptions = {}): Promise<{ job: Job; deduplicated: boolean }> {
    const definition = this.definition(type);
    parseWith(definition.payload, payload, `Payload for "${type}"`, 'JOB_PAYLOAD_INVALID');
    const encoded = canonicalJson(payload);
    const now = this.#clock.now();
    const runAt = options.runAt?.getTime() ?? now + (options.delayMs ?? 0);
    const id = this.#ids('job');
    const outcome = this.#db.transaction(() => {
      const { changes } = this.#db.run(
        `INSERT INTO forge_jobs (id, type, status, payload, priority, max_attempts, run_at, created_at, idempotency_key, correlation_id)
         VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        [id, type, encoded, options.priority ?? 0, definition.maxAttempts ?? 3, runAt, now, options.idempotencyKey ?? null, options.correlationId ?? correlationId()],
      );
      if (changes === 1) {
        this.#log(id, 0, 'enqueued');
        return { row: this.#row(id), deduplicated: false };
      }
      const existing = this.#db.get<JobRow>('SELECT * FROM forge_jobs WHERE type = ? AND idempotency_key = ?', [type, options.idempotencyKey ?? null])!;
      if (existing.payload !== encoded) {
        throw new ForgeError('IDEMPOTENCY_CONFLICT', 'This idempotency key was used with a different payload.', { category: 'conflict' });
      }
      return { row: existing, deduplicated: true };
    });
    if (!outcome.deduplicated) this.wake();
    return { job: fromRow(outcome.row), deduplicated: outcome.deduplicated };
  }

  #row(id: string): JobRow {
    const row = this.#db.get<JobRow>('SELECT * FROM forge_jobs WHERE id = ?', [id]);
    if (!row) throw new ForgeError('JOB_NOT_FOUND', 'There is no such job.', { category: 'not_found' });
    return row;
  }

  #log(id: string, attempt: number, event: string, message?: string): void {
    this.#db.run('INSERT INTO forge_job_logs (job_id, at, attempt, event, message) VALUES (?, ?, ?, ?, ?)', [
      id, this.#clock.now(), attempt, event, message === undefined ? null : redactString(message).slice(0, 2000),
    ]);
  }

  async get(id: string): Promise<Job> {
    return fromRow(this.#row(id));
  }

  /** Newest first. */
  async list(filter: { status?: JobStatus; type?: string; limit?: number } = {}): Promise<Job[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter.status !== undefined) where.push('status = ?') && params.push(filter.status);
    if (filter.type !== undefined) where.push('type = ?') && params.push(filter.type);
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 50), 1), 500);
    return this.#db
      .all<JobRow>(`SELECT * FROM forge_jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`, [...params, limit])
      .map(fromRow);
  }

  async logs(id: string): Promise<JobLogEntry[]> {
    this.#row(id);
    return this.#db
      .all<{ at: number; attempt: number; event: string; message: string | null }>('SELECT at, attempt, event, message FROM forge_job_logs WHERE job_id = ? ORDER BY seq', [id])
      .map(({ at, attempt, event, message }) => ({ at: iso(at), attempt, event, ...(message === null ? {} : { message }) }));
  }

  /** A queued job is cancelled at once. A running one is asked to stop and may still finish first. */
  async cancel(id: string): Promise<Job> {
    this.#db.transaction(() => {
      const row = this.#row(id);
      if (row.status === 'queued') {
        this.#db.run("UPDATE forge_jobs SET status = 'cancelled', finished_at = ?, cancel_requested = 1 WHERE id = ?", [this.#clock.now(), id]);
        this.#log(id, row.attempts, 'cancelled');
      } else if (row.status === 'running') {
        this.#db.run('UPDATE forge_jobs SET cancel_requested = 1 WHERE id = ?', [id]);
        this.#log(id, row.attempts, 'cancel requested');
      } else {
        throw new ForgeError('JOB_STATE', `The job is already ${row.status}.`, { category: 'conflict', details: { status: row.status } });
      }
    });
    this.#cancelers.get(id)?.();
    return this.get(id);
  }

  /** Give a dead or cancelled job a fresh set of attempts. */
  async retry(id: string): Promise<Job> {
    this.#db.transaction(() => {
      const row = this.#row(id);
      if (row.status !== 'dead' && row.status !== 'cancelled') {
        throw new ForgeError('JOB_STATE', `A ${row.status} job cannot be retried.`, { category: 'conflict', details: { status: row.status } });
      }
      this.#db.run(
        "UPDATE forge_jobs SET status = 'queued', max_attempts = attempts + ?, run_at = ?, cancel_requested = 0, finished_at = NULL WHERE id = ?",
        [this.definition(row.type).maxAttempts ?? 3, this.#clock.now(), id],
      );
      this.#log(id, row.attempts, 'retried by request');
    });
    this.wake();
    return this.get(id);
  }

  async stats(): Promise<Record<JobStatus, number> & { oldestQueuedAgeMs: number | null }> {
    const counts = Object.fromEntries(JOB_STATUSES.map((status) => [status, 0])) as Record<JobStatus, number>;
    for (const row of this.#db.all<{ status: JobStatus; n: number }>('SELECT status, count(*) AS n FROM forge_jobs GROUP BY status')) counts[row.status] = row.n;
    const now = this.#clock.now();
    const oldest = this.#db.get<{ at: number | null }>("SELECT min(run_at) AS at FROM forge_jobs WHERE status = 'queued' AND run_at <= ?", [now])!.at;
    return { ...counts, oldestQueuedAgeMs: oldest === null ? null : now - oldest };
  }

  /** Delete finished jobs and their logs. Dead jobs are kept unless asked for. */
  async prune(options: { olderThanMs: number; includeDead?: boolean }): Promise<number> {
    const statuses = options.includeDead ? "('succeeded', 'cancelled', 'dead')" : "('succeeded', 'cancelled')";
    return this.#db.run(`DELETE FROM forge_jobs WHERE status IN ${statuses} AND finished_at < ?`, [this.#clock.now() - options.olderThanMs]).changes;
  }

  /**
   * Run a job at a fixed interval. Calling again with the same name updates it. Intervals missed
   * while the application was off produce one run, not a backlog.
   */
  async schedule(name: string, options: { type: string; payload: unknown; everyMs: number }): Promise<void> {
    const definition = this.definition(options.type);
    parseWith(definition.payload, options.payload, `Payload for "${options.type}"`, 'JOB_PAYLOAD_INVALID');
    if (!(options.everyMs >= 1000)) throw new ForgeError('SCHEDULE_INVALID', 'The shortest interval is one second.', { category: 'validation' });
    const every = Math.trunc(options.everyMs);
    this.#db.run(
      `INSERT INTO forge_job_schedules VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET type = excluded.type, payload = excluded.payload, every_ms = excluded.every_ms,
         next_run_at = min(next_run_at, excluded.next_run_at)`,
      [name, options.type, canonicalJson(options.payload), every, this.#clock.now() + every],
    );
  }

  async unschedule(name: string): Promise<boolean> {
    return this.#db.run('DELETE FROM forge_job_schedules WHERE name = ?', [name]).changes > 0;
  }

  /** Used by workers. Turns due schedules into jobs. */
  enqueueScheduled(): void {
    const now = this.#clock.now();
    if (!this.#db.get('SELECT 1 AS due FROM forge_job_schedules WHERE next_run_at <= ? LIMIT 1', [now])) return;
    this.#db.transaction(() => {
      const due = this.#db.all<{ name: string; type: string; payload: string; every_ms: number; next_run_at: number }>('SELECT * FROM forge_job_schedules WHERE next_run_at <= ?', [now]);
      for (const row of due) {
        const definition = this.#definitions.get(row.type);
        // Another application version may own this schedule.
        if (!definition) continue;
        const id = this.#ids('job');
        this.#db.run(
          `INSERT INTO forge_jobs (id, type, status, payload, priority, max_attempts, run_at, created_at, idempotency_key, correlation_id)
           VALUES (?, ?, 'queued', ?, 0, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          [id, row.type, row.payload, definition.maxAttempts ?? 3, now, now, `schedule:${row.name}:${row.next_run_at}`, this.#ids('cor')],
        );
        this.#db.run('UPDATE forge_job_schedules SET next_run_at = ? WHERE name = ?', [now + row.every_ms - ((now - row.next_run_at) % row.every_ms), row.name]);
      }
    });
  }

  /** Used by workers. Atomically takes the next runnable job of the given types. */
  claim(types: readonly string[], leaseMs: number): Lease | undefined {
    if (types.length === 0) return undefined;
    const now = this.#clock.now();
    const marks = types.map(() => '?').join(', ');
    return this.#db.transaction(() => {
      // Jobs whose worker vanished either go back in line or, out of attempts, are given up.
      const lost = this.#db.all<JobRow>("SELECT * FROM forge_jobs WHERE status = 'running' AND lease_expires_at <= ?", [now]);
      for (const row of lost) {
        const final = row.cancel_requested ? 'cancelled' : row.attempts >= row.max_attempts ? 'dead' : 'queued';
        this.#db.run(
          "UPDATE forge_jobs SET status = ?, lease_token = NULL, lease_expires_at = NULL, finished_at = ?, error_code = 'LEASE_EXPIRED', error_message = 'The worker stopped responding.' WHERE id = ?",
          [final, final === 'queued' ? null : now, row.id],
        );
        this.#log(row.id, row.attempts, 'lease expired', `Now ${final}`);
      }
      const row = this.#db.get<JobRow>(
        `SELECT * FROM forge_jobs WHERE status = 'queued' AND run_at <= ? AND type IN (${marks}) ORDER BY priority DESC, run_at, seq LIMIT 1`,
        [now, ...types],
      );
      if (!row) return undefined;
      const token = this.#ids('lease');
      this.#db.run(
        "UPDATE forge_jobs SET status = 'running', attempts = attempts + 1, started_at = ?, lease_token = ?, lease_expires_at = ? WHERE id = ?",
        [now, token, now + leaseMs, row.id],
      );
      this.#log(row.id, row.attempts + 1, 'started');
      return { job: fromRow(this.#row(row.id)), token };
    });
  }

  /** Used by workers. Returns false when the lease was lost and the work must stop. */
  renew(lease: Lease, leaseMs: number): { held: boolean; cancelRequested: boolean } {
    const row = this.#db.get<{ cancel_requested: number }>(
      "UPDATE forge_jobs SET lease_expires_at = ? WHERE id = ? AND lease_token = ? AND status = 'running' RETURNING cancel_requested",
      [this.#clock.now() + leaseMs, lease.job.id, lease.token],
    );
    return { held: row !== undefined, cancelRequested: row?.cancel_requested === 1 };
  }

  /** Used by workers. Returns false, changing nothing, when the lease is no longer held. */
  settle(
    lease: Lease,
    outcome:
      | { kind: 'succeeded'; result: unknown }
      | { kind: 'failed'; code: string; message: string; retryAt: number | undefined }
      | { kind: 'cancelled' }
      | { kind: 'released' },
  ): boolean {
    const now = this.#clock.now();
    const { id, attempts } = lease.job;
    const update = (sql: string, params: SqlValue[]) =>
      this.#db.run(`UPDATE forge_jobs SET lease_token = NULL, lease_expires_at = NULL, ${sql} WHERE id = ? AND lease_token = ? AND status = 'running'`, [...params, id, lease.token]).changes === 1;
    return this.#db.transaction(() => {
      if (outcome.kind === 'succeeded') {
        const ok = update("status = 'succeeded', finished_at = ?, result = ?, error_code = NULL, error_message = NULL", [now, JSON.stringify(outcome.result ?? null)]);
        if (ok) this.#log(id, attempts, 'succeeded');
        return ok;
      }
      if (outcome.kind === 'cancelled') {
        const ok = update("status = 'cancelled', finished_at = ?", [now]);
        if (ok) this.#log(id, attempts, 'cancelled');
        return ok;
      }
      if (outcome.kind === 'released') {
        // A clean shutdown is not the job's fault, so the attempt is handed back.
        const ok = update("status = 'queued', attempts = attempts - 1, run_at = ?", [now]);
        if (ok) this.#log(id, attempts, 'released', 'The worker shut down');
        return ok;
      }
      const message = redactString(outcome.message).slice(0, 1000);
      const ok =
        outcome.retryAt === undefined
          ? update("status = 'dead', finished_at = ?, error_code = ?, error_message = ?", [now, outcome.code, message])
          : update("status = 'queued', run_at = ?, error_code = ?, error_message = ?", [outcome.retryAt, outcome.code, message]);
      if (ok) this.#log(id, attempts, outcome.retryAt === undefined ? 'gave up' : 'failed, will retry', `${outcome.code}: ${message}`);
      return ok;
    });
  }

  appendLog(lease: Lease, message: string): void {
    this.#log(lease.job.id, lease.job.attempts, 'log', message);
  }

  /** In-process notifications, so that local work starts without waiting for a poll. */
  onWake(listener: () => void): () => void {
    this.#wakers.add(listener);
    return () => this.#wakers.delete(listener);
  }

  wake(): void {
    for (const waker of this.#wakers) waker();
  }

  onCancel(id: string, listener: () => void): () => void {
    this.#cancelers.set(id, listener);
    return () => this.#cancelers.delete(id);
  }

  get types(): string[] {
    return [...this.#definitions.keys()];
  }

  now(): number {
    return this.#clock.now();
  }
}
