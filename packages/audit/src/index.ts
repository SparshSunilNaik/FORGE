import {
  ForgeError,
  capabilityKey,
  correlationId,
  defineCapability,
  parseWith,
  randomId,
  redact,
  systemClock,
  type Capability,
  type Clock,
  type IdSource,
} from '@forge-foundation/core';
import { Storage, type MigrationSet, type SqlValue, type SqliteDatabase } from '@forge-foundation/storage';
import { z } from 'zod';
import { VERSION } from './version.ts';

export { VERSION };

export const AuditEventSchema = z
  .object({
    id: z.string(),
    at: z.iso.datetime(),
    actor: z.object({
      id: z.string().min(1),
      kind: z.enum(['user', 'service', 'agent', 'system', 'anonymous']),
      onBehalfOf: z.string().optional(),
    }),
    action: z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/, 'must look like "area.action"'),
    resource: z.object({ type: z.string(), id: z.string() }).optional(),
    outcome: z.enum(['success', 'failure', 'denied', 'pending']),
    correlationId: z.string(),
    /** The permission that was checked, and why it was or was not granted. */
    permission: z.object({ name: z.string(), reason: z.string() }).optional(),
    metadata: z.record(z.string(), z.unknown()),
  })
  .meta({ id: 'AuditEvent', title: 'FORGE audit event' });
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export type AuditInput = Omit<AuditEvent, 'id' | 'at' | 'correlationId' | 'metadata'> & {
  correlationId?: string;
  metadata?: Record<string, unknown>;
};

/** What other packages need in order to report. Implement it to send events elsewhere. */
export interface AuditSink {
  record(event: AuditInput): void;
}

export const auditMigrations: MigrationSet = {
  namespace: 'forge.audit',
  migrations: [
    {
      version: 1,
      name: 'events',
      up: `CREATE TABLE forge_audit_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, actor_id TEXT NOT NULL, actor_kind TEXT NOT NULL, on_behalf_of TEXT,
        action TEXT NOT NULL, resource_type TEXT, resource_id TEXT, outcome TEXT NOT NULL,
        correlation_id TEXT NOT NULL, permission TEXT, metadata TEXT NOT NULL
      ) STRICT;
      CREATE INDEX forge_audit_at ON forge_audit_events (at);
      CREATE INDEX forge_audit_correlation ON forge_audit_events (correlation_id);
      CREATE INDEX forge_audit_action ON forge_audit_events (action, at);
      CREATE TRIGGER forge_audit_no_update BEFORE UPDATE ON forge_audit_events
      BEGIN SELECT RAISE(ABORT, 'audit events cannot be changed'); END;`,
    },
  ],
};

export interface AuditQuery {
  actorId?: string;
  action?: string;
  outcome?: AuditEvent['outcome'];
  correlationId?: string;
  /** Inclusive ISO times. */
  from?: string;
  to?: string;
  limit?: number;
  /** The `next` value of the previous page. */
  cursor?: string;
}

interface EventRow {
  seq: number;
  id: string;
  at: string;
  actor_id: string;
  actor_kind: AuditEvent['actor']['kind'];
  on_behalf_of: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  outcome: AuditEvent['outcome'];
  correlation_id: string;
  permission: string | null;
  metadata: string;
}

const fromRow = (row: EventRow): AuditEvent => ({
  id: row.id,
  at: row.at,
  actor: { id: row.actor_id, kind: row.actor_kind, ...(row.on_behalf_of ? { onBehalfOf: row.on_behalf_of } : {}) },
  action: row.action,
  ...(row.resource_type && row.resource_id !== null ? { resource: { type: row.resource_type, id: row.resource_id } } : {}),
  outcome: row.outcome,
  correlationId: row.correlation_id,
  ...(row.permission ? { permission: JSON.parse(row.permission) as { name: string; reason: string } } : {}),
  metadata: JSON.parse(row.metadata) as Record<string, unknown>,
});

/**
 * Append-only record of security-relevant actions. Metadata is always redacted and bounded.
 * Triggers stop accidental edits; anyone who can write the database file can still alter it.
 */
export class AuditLog implements AuditSink {
  readonly #db: SqliteDatabase;
  readonly #clock: Clock;
  readonly #ids: IdSource;
  readonly #redactKeys: string[];

  constructor(options: { db: SqliteDatabase; clock?: Clock; ids?: IdSource; redactKeys?: string[] }) {
    this.#db = options.db;
    this.#clock = options.clock ?? systemClock;
    this.#ids = options.ids ?? randomId;
    this.#redactKeys = options.redactKeys ?? [];
  }

  /** Synchronous, so it joins the caller's transaction and is durable when this returns. */
  record(input: AuditInput): AuditEvent {
    const event = parseWith(
      AuditEventSchema,
      {
        ...input,
        id: this.#ids('aud'),
        at: new Date(this.#clock.now()).toISOString(),
        correlationId: input.correlationId ?? correlationId(),
        metadata: redact(input.metadata ?? {}, { keys: this.#redactKeys, maxString: 1000, maxItems: 50, maxDepth: 5 }),
      },
      'Audit event',
    );
    this.#db.run('INSERT INTO forge_audit_events VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      event.id, event.at, event.actor.id, event.actor.kind, event.actor.onBehalfOf ?? null, event.action,
      event.resource?.type ?? null, event.resource?.id ?? null, event.outcome, event.correlationId,
      event.permission ? JSON.stringify(event.permission) : null, JSON.stringify(event.metadata),
    ]);
    return event;
  }

  /** Newest first. */
  async query(query: AuditQuery = {}): Promise<{ events: AuditEvent[]; next?: string }> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    const add = (sql: string, ...values: SqlValue[]) => {
      where.push(sql);
      params.push(...values);
    };
    if (query.actorId !== undefined) add('(actor_id = ? OR on_behalf_of = ?)', query.actorId, query.actorId);
    if (query.action !== undefined) add('action = ?', query.action);
    if (query.outcome !== undefined) add('outcome = ?', query.outcome);
    if (query.correlationId !== undefined) add('correlation_id = ?', query.correlationId);
    if (query.from !== undefined) add('at >= ?', query.from);
    if (query.to !== undefined) add('at <= ?', query.to);
    if (query.cursor !== undefined) {
      if (!/^\d{1,15}$/.test(query.cursor)) throw new ForgeError('CURSOR_INVALID', 'The cursor is not valid.', { category: 'validation' });
      add('seq < ?', Number(query.cursor));
    }
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 500);
    const rows = this.#db.all<EventRow>(
      `SELECT * FROM forge_audit_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`,
      [...params, limit + 1],
    );
    const page = rows.slice(0, limit);
    return { events: page.map(fromRow), ...(rows.length > limit ? { next: String(page.at(-1)!.seq) } : {}) };
  }

  /** Delete events older than the retention period, leaving a record that this happened. */
  async prune(options: { olderThanDays: number; actor: AuditEvent['actor'] }): Promise<number> {
    if (!(options.olderThanDays > 0)) throw new ForgeError('RETENTION_INVALID', 'Retention must be longer than zero days.', { category: 'validation' });
    const cutoff = new Date(this.#clock.now() - options.olderThanDays * 86_400_000).toISOString();
    return this.#db.transaction(() => {
      const { changes } = this.#db.run('DELETE FROM forge_audit_events WHERE at < ?', [cutoff]);
      if (changes > 0) this.record({ actor: options.actor, action: 'audit.pruned', outcome: 'success', metadata: { removed: changes, before: cutoff } });
      return changes;
    });
  }
}

export const Audit = capabilityKey<AuditLog>('audit');

export function auditCapability(options: { retentionDays?: number; redactKeys?: string[] } = {}): Capability<AuditLog> {
  return defineCapability({
    key: Audit,
    version: VERSION,
    description: 'Append-only audit log',
    requires: [Storage],
    setup: ({ get, clock }) => new AuditLog({ db: get(Storage), clock, ...(options.redactKeys ? { redactKeys: options.redactKeys } : {}) }),
    start: async (audit, { logger }) => {
      if (options.retentionDays === undefined) return;
      const removed = await audit.prune({ olderThanDays: options.retentionDays, actor: { id: 'system:audit-retention', kind: 'system' } });
      if (removed > 0) logger.info('Audit retention applied', { removed, retentionDays: options.retentionDays });
    },
  });
}
