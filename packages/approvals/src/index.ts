import {
  EventBus,
  ForgeError,
  canonicalJson,
  capabilityKey,
  correlationId,
  defineCapability,
  randomId,
  redact,
  sha256,
  systemClock,
  toSafeError,
  type Capability,
  type Clock,
  type IdSource,
} from '@forge-foundation/core';
import { describePrincipal, ownerOf, type Policy, type Principal } from '@forge-foundation/permissions';
import { Storage, type MigrationSet, type SqlValue, type SqliteDatabase } from '@forge-foundation/storage';
import { z } from 'zod';
import { VERSION } from './version.ts';

export { VERSION };

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired', 'cancelled', 'executing', 'executed', 'failed', 'interrupted'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

const Party = z.object({ id: z.string(), kind: z.string(), onBehalfOf: z.string().optional() });

export const ApprovalSchema = z
  .object({
    id: z.string(),
    status: z.enum(APPROVAL_STATUSES),
    requester: Party,
    /** Process that asked, for tracing. */
    process: z.object({ pid: z.number(), host: z.string().optional() }),
    action: z.string(),
    /** Copy of the arguments for lists and logs, with likely secrets and very long values left out. */
    display: z.unknown(),
    /** Whether `display` differs from the arguments that will be used. Approving then needs `operation`. */
    masked: z.boolean(),
    /** SHA-256 over the action, exact arguments, resource, requester and binding. */
    digest: z.string(),
    risk: z.enum(RISK_LEVELS),
    resource: z.string().optional(),
    reason: z.string().optional(),
    correlationId: z.string(),
    createdAt: z.string(),
    /** While pending: when the chance to decide ends. Once approved: when the chance to execute ends. */
    expiresAt: z.string(),
    decision: z.object({ approver: Party, at: z.string(), note: z.string().optional() }).optional(),
    execution: z.object({ id: z.string(), startedAt: z.string(), finishedAt: z.string().optional(), errorCode: z.string().optional() }).optional(),
  })
  .meta({ id: 'Approval', title: 'FORGE approval request' });
export type Approval = z.infer<typeof ApprovalSchema>;

/** The exact thing being approved. Any difference at execution time is refused. */
export interface Operation {
  action: string;
  args: unknown;
  resource?: string;
  /** Pins anything else that must not change, such as the definition of the tool to run. */
  binding?: string;
}

export interface ApprovalRequest extends Operation {
  requester: Principal;
  risk: RiskLevel;
  reason?: string;
  ttlMs?: number;
  /** Repeating a request with the same key returns the first one. */
  idempotencyKey?: string;
  correlationId?: string;
}

export const approvalMigrations: MigrationSet = {
  namespace: 'forge.approvals',
  migrations: [
    {
      version: 1,
      name: 'approvals',
      up: `CREATE TABLE forge_approvals (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
        requester_id TEXT NOT NULL, requester_kind TEXT NOT NULL, owner_id TEXT NOT NULL, process TEXT NOT NULL,
        action TEXT NOT NULL, args TEXT NOT NULL, display TEXT NOT NULL, digest TEXT NOT NULL,
        risk TEXT NOT NULL, resource TEXT, reason TEXT, correlation_id TEXT NOT NULL, idempotency_key TEXT,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        approver TEXT, decided_at INTEGER, note TEXT,
        execution_id TEXT, started_at INTEGER, finished_at INTEGER, error_code TEXT
      ) STRICT;
      CREATE UNIQUE INDEX forge_approvals_key ON forge_approvals (requester_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE INDEX forge_approvals_status ON forge_approvals (status, expires_at);`,
    },
  ],
};

interface ApprovalRow {
  seq: number;
  id: string;
  status: ApprovalStatus;
  requester_id: string;
  requester_kind: string;
  owner_id: string;
  process: string;
  action: string;
  args: string;
  display: string;
  digest: string;
  risk: RiskLevel;
  resource: string | null;
  reason: string | null;
  correlation_id: string;
  idempotency_key: string | null;
  created_at: number;
  expires_at: number;
  approver: string | null;
  decided_at: number | null;
  note: string | null;
  execution_id: string | null;
  started_at: number | null;
  finished_at: number | null;
  error_code: string | null;
}

const iso = (ms: number) => new Date(ms).toISOString();

const fromRow = (row: ApprovalRow): Approval => ({
  id: row.id,
  status: row.status,
  requester: { id: row.requester_id, kind: row.requester_kind, ...(row.owner_id === row.requester_id ? {} : { onBehalfOf: row.owner_id }) },
  process: JSON.parse(row.process) as Approval['process'],
  action: row.action,
  display: JSON.parse(row.display),
  masked: canonicalJson(JSON.parse(row.display)) !== row.args,
  digest: row.digest,
  risk: row.risk,
  ...(row.resource === null ? {} : { resource: row.resource }),
  ...(row.reason === null ? {} : { reason: row.reason }),
  correlationId: row.correlation_id,
  createdAt: iso(row.created_at),
  expiresAt: iso(row.expires_at),
  ...(row.approver === null
    ? {}
    : { decision: { approver: JSON.parse(row.approver) as z.infer<typeof Party>, at: iso(row.decided_at!), ...(row.note === null ? {} : { note: row.note }) } }),
  ...(row.execution_id === null
    ? {}
    : {
        execution: {
          id: row.execution_id,
          startedAt: iso(row.started_at!),
          ...(row.finished_at === null ? {} : { finishedAt: iso(row.finished_at) }),
          ...(row.error_code === null ? {} : { errorCode: row.error_code }),
        },
      }),
});

/** Cannot be worked out from an `Approval`, so having it shows that the arguments were fetched. */
const sealOf = (row: ApprovalRow): string => sha256(`seen:${row.id}:${row.args}`);

export function operationDigest(requesterId: string, operation: Operation): string {
  return sha256(
    canonicalJson({
      requester: requesterId,
      action: operation.action,
      args: operation.args,
      resource: operation.resource ?? null,
      binding: operation.binding ?? null,
    }),
  );
}

export interface ApprovalEngineOptions {
  db: SqliteDatabase;
  policy: Policy;
  clock?: Clock;
  ids?: IdSource;
  /** Time allowed for a decision. Default 1 hour. */
  decisionTtlMs?: number;
  /** Time allowed between approval and execution. Default 15 minutes. */
  executionTtlMs?: number;
  /** Which kinds of principal may decide. Default: people only. */
  approverKinds?: ReadonlyArray<Principal['kind']>;
  /** Also refuse the person an agent acts for, so that two people are always involved. */
  requireSecondPerson?: boolean;
  redactKeys?: string[];
}

export interface ApprovalEvents {
  changed: Approval;
}

/**
 * Durable approvals. State lives in SQLite and every transition is a conditional update, so two
 * processes can never both decide, or both execute, the same request.
 *
 * Execution is at most once: a crash after `executing` leaves an `interrupted` record for a
 * person to look at, because FORGE cannot know whether the action took effect.
 */
export class ApprovalEngine {
  readonly events = new EventBus<ApprovalEvents>();
  readonly #o: ApprovalEngineOptions;
  readonly #db: SqliteDatabase;
  readonly #clock: Clock;
  readonly #ids: IdSource;

  constructor(options: ApprovalEngineOptions) {
    this.#o = options;
    this.#db = options.db;
    this.#clock = options.clock ?? systemClock;
    this.#ids = options.ids ?? randomId;
  }

  #row(id: string): ApprovalRow {
    const row = this.#db.get<ApprovalRow>('SELECT * FROM forge_approvals WHERE id = ?', [id]);
    if (!row) throw new ForgeError('APPROVAL_NOT_FOUND', 'There is no such approval request.', { category: 'not_found' });
    return row;
  }

  #changed(id: string): Approval {
    const approval = fromRow(this.#row(id));
    this.events.emit('changed', approval);
    return approval;
  }

  async request(request: ApprovalRequest): Promise<Approval> {
    const now = this.#clock.now();
    const args = canonicalJson(request.args);
    const digest = operationDigest(request.requester.id, request);
    const ttl = request.ttlMs ?? this.#o.decisionTtlMs ?? 3_600_000;
    if (!(ttl > 0)) throw new ForgeError('VALIDATION_FAILED', 'An approval needs a positive lifetime.', { category: 'validation' });
    await this.expireDue();
    const id = this.#ids('apr');
    const existing = this.#db.transaction(() => {
      if (request.idempotencyKey !== undefined) {
        const row = this.#db.get<ApprovalRow>('SELECT * FROM forge_approvals WHERE requester_id = ? AND idempotency_key = ?', [request.requester.id, request.idempotencyKey]);
        if (row && row.digest !== digest) {
          throw new ForgeError('IDEMPOTENCY_CONFLICT', 'This idempotency key was used for a different operation.', { category: 'conflict' });
        }
        if (row) return row;
      }
      this.#db.run(
        `INSERT INTO forge_approvals (id, status, requester_id, requester_kind, owner_id, process, action, args, display, digest, risk, resource, reason, correlation_id, idempotency_key, created_at, expires_at)
         VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, request.requester.id, request.requester.kind, ownerOf(request.requester), JSON.stringify({ pid: process.pid }), request.action, args,
          JSON.stringify(redact(request.args, { keys: this.#o.redactKeys ?? [] }) ?? null), digest, request.risk, request.resource ?? null,
          request.reason ?? null, request.correlationId ?? correlationId(), request.idempotencyKey ?? null, now, now + ttl,
        ],
      );
      return undefined;
    });
    return existing ? fromRow(existing) : this.#changed(id);
  }

  async get(id: string): Promise<Approval> {
    await this.expireDue();
    return fromRow(this.#row(id));
  }

  /** Newest first. */
  async list(filter: { status?: ApprovalStatus; ownerId?: string; limit?: number } = {}): Promise<Approval[]> {
    await this.expireDue();
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter.status !== undefined) where.push('status = ?') && params.push(filter.status);
    if (filter.ownerId !== undefined) where.push('owner_id = ?') && params.push(filter.ownerId);
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 50), 1), 500);
    return this.#db
      .all<ApprovalRow>(`SELECT * FROM forge_approvals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`, [...params, limit])
      .map(fromRow);
  }

  /**
   * Record a decision. The approver needs `approvals:decide`, must be a person by default who
   * signed in without a token, and can never be the requester.
   *
   * Approving a request whose `display` is `masked` needs `seen`, which only `operation` gives,
   * together with the exact arguments. Show those to the person before you pass it.
   */
  async decide(id: string, input: { decision: 'approve' | 'deny'; approver: Principal; note?: string; seen?: string }): Promise<Approval> {
    const { approver } = input;
    this.#o.policy.require(approver, 'approvals:decide');
    if (approver.token !== undefined && approver.kind === 'user') {
      throw new ForgeError('APPROVER_NOT_ALLOWED', 'An API token cannot decide approvals. Sign in instead.', { category: 'forbidden' });
    }
    if (!(this.#o.approverKinds ?? ['user']).includes(approver.kind)) {
      throw new ForgeError('APPROVER_NOT_ALLOWED', `A principal of kind "${approver.kind}" cannot decide approvals.`, { category: 'forbidden' });
    }
    await this.expireDue();
    const target = this.#row(id);
    if (target.requester_id === approver.id || (this.#o.requireSecondPerson && target.owner_id === ownerOf(approver))) {
      throw new ForgeError('SELF_APPROVAL', 'A request cannot be decided by whoever made it.', { category: 'forbidden' });
    }
    const now = this.#clock.now();
    const approved = input.decision === 'approve';
    if (approved && input.seen !== sealOf(target) && fromRow(target).masked) {
      throw new ForgeError('APPROVAL_NOT_SEEN', 'Part of this request is hidden or cut. Look at the exact arguments before you approve it.', { category: 'conflict' });
    }
    const { changes } = this.#db.run(
      `UPDATE forge_approvals SET status = ?, approver = ?, decided_at = ?, note = ?, expires_at = CASE WHEN ? THEN ? ELSE expires_at END
       WHERE id = ? AND status = 'pending' AND expires_at > ?`,
      [
        approved ? 'approved' : 'denied', JSON.stringify(describePrincipal(approver)), now, input.note ?? null,
        approved ? 1 : 0, now + (this.#o.executionTtlMs ?? 900_000), id, now,
      ],
    );
    if (changes === 0) throw this.#wrongState(id, 'decided');
    return this.#changed(id);
  }

  #wrongState(id: string, verb: string): ForgeError {
    const status = this.#row(id).status;
    return new ForgeError('APPROVAL_STATE', `This request is ${status} and can no longer be ${verb}.`, { category: 'conflict', details: { status } });
  }

  /** Withdraw a request. Allowed for its owner and for anyone who may decide it. */
  async cancel(id: string, input: { by: Principal; note?: string }): Promise<Approval> {
    const row = this.#row(id);
    if (row.owner_id !== ownerOf(input.by)) this.#o.policy.require(input.by, 'approvals:decide');
    const { changes } = this.#db.run(
      "UPDATE forge_approvals SET status = 'cancelled', note = COALESCE(?, note), finished_at = ? WHERE id = ? AND status IN ('pending', 'approved')",
      [input.note ?? null, this.#clock.now(), id],
    );
    if (changes === 0) throw this.#wrongState(id, 'cancelled');
    return this.#changed(id);
  }

  /**
   * The exact arguments of a request, for whoever will execute it and for a person deciding about
   * it. They may hold secrets, so give them only to someone who may decide.
   */
  async operation(id: string): Promise<{ requesterId: string; action: string; args: unknown; resource?: string; seen: string }> {
    const row = this.#row(id);
    return { requesterId: row.requester_id, action: row.action, args: JSON.parse(row.args), seen: sealOf(row), ...(row.resource === null ? {} : { resource: row.resource }) };
  }

  /**
   * Consume an approval and run `fn`. The approval is spent before `fn` starts, so it can never
   * be replayed, and `operation` must match what was approved exactly.
   */
  async execute<T>(id: string, input: Operation & { requester: Principal }, fn: (approval: Approval) => Promise<T>): Promise<T> {
    await this.expireDue();
    const row = this.#row(id);
    if (row.requester_id !== input.requester.id || row.digest !== operationDigest(input.requester.id, input)) {
      throw new ForgeError('APPROVAL_MISMATCH', 'The operation differs from the one that was approved.', { category: 'forbidden' });
    }
    const now = this.#clock.now();
    const { changes } = this.#db.run(
      "UPDATE forge_approvals SET status = 'executing', execution_id = ?, started_at = ? WHERE id = ? AND status = 'approved' AND digest = ? AND expires_at > ?",
      [this.#ids('exe'), now, id, row.digest, now],
    );
    if (changes === 0) throw this.#wrongState(id, 'executed');
    const approval = this.#changed(id);
    const finish = (status: 'executed' | 'failed', errorCode: string | null) => {
      this.#db.run("UPDATE forge_approvals SET status = ?, finished_at = ?, error_code = ? WHERE id = ? AND status = 'executing'", [status, this.#clock.now(), errorCode, id]);
      this.#changed(id);
    };
    let result: T;
    try {
      result = await fn(approval);
    } catch (error) {
      finish('failed', toSafeError(error).code);
      throw error;
    }
    finish('executed', null);
    return result;
  }

  /** Mark overdue requests as expired. Runs before every read, so it needs no timer. */
  async expireDue(): Promise<number> {
    const now = this.#clock.now();
    const due = this.#db.all<{ id: string }>(
      "UPDATE forge_approvals SET status = 'expired', finished_at = ? WHERE status IN ('pending', 'approved') AND expires_at <= ? RETURNING id",
      [now, now],
    );
    for (const { id } of due) this.#changed(id);
    return due.length;
  }

  /**
   * Call once at startup, while holding the single-instance lock. Anything still `executing`
   * belonged to a process that died; its effect is unknown, so it is never retried.
   */
  async recoverInterrupted(): Promise<Approval[]> {
    const rows = this.#db.all<{ id: string }>(
      "UPDATE forge_approvals SET status = 'interrupted', finished_at = ?, error_code = 'INTERRUPTED' WHERE status = 'executing' RETURNING id",
      [this.#clock.now()],
    );
    return rows.map(({ id }) => this.#changed(id));
  }

  async pendingCount(): Promise<number> {
    await this.expireDue();
    return this.#db.get<{ n: number }>("SELECT count(*) AS n FROM forge_approvals WHERE status = 'pending'")!.n;
  }
}

export const Approvals = capabilityKey<ApprovalEngine>('approvals');

export function approvalsCapability(options: Omit<ApprovalEngineOptions, 'db' | 'clock'>): Capability<ApprovalEngine> {
  return defineCapability({
    key: Approvals,
    version: VERSION,
    description: 'Durable approvals',
    requires: [Storage],
    setup: ({ get, clock }) => new ApprovalEngine({ ...options, db: get(Storage), clock }),
    start: async (engine, { logger }) => {
      for (const approval of await engine.recoverInterrupted()) {
        logger.warn('An approved action was interrupted by a crash; check whether it took effect', { approval: approval.id, action: approval.action });
      }
    },
    health: async (engine) => ({ status: 'ok', data: { pending: await engine.pendingCount() } }),
  });
}
