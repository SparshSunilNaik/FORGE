import { ForgeError, errorMessage, sha256, systemClock, type Clock } from '@forge-foundation/core';
import type { SqliteDatabase } from './database.ts';

export interface Migration {
  /** Contiguous from 1. Never edit a released migration: add another. */
  version: number;
  name: string;
  up: string | ((db: SqliteDatabase) => void);
  /** Changes the recorded checksum of a function migration. SQL migrations are hashed directly. */
  revision?: string;
}

/** Each package owns a namespace, so packages can evolve their tables independently. */
export interface MigrationSet {
  namespace: string;
  migrations: readonly Migration[];
}

export interface AppliedMigration {
  namespace: string;
  version: number;
  name: string;
  checksum: string;
  appliedAt: string;
  durationMs: number;
}

export interface PlannedMigration {
  namespace: string;
  version: number;
  name: string;
}

export type MigrationEvent =
  | { type: 'migration.started'; namespace: string; version: number; name: string }
  | { type: 'migration.applied'; namespace: string; version: number; name: string; durationMs: number }
  | { type: 'migration.failed'; namespace: string; version: number; name: string; error: string };

const TABLE = `CREATE TABLE IF NOT EXISTS _forge_migrations (
  namespace TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL, duration_ms REAL NOT NULL, PRIMARY KEY (namespace, version)
) STRICT`;

const checksum = (migration: Migration) =>
  sha256(typeof migration.up === 'string' ? migration.up.replace(/\r\n/g, '\n') : `fn:${migration.name}:${migration.revision ?? '1'}`);

function hasTable(db: SqliteDatabase): boolean {
  return db.get("SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = '_forge_migrations'") !== undefined;
}

export function appliedMigrations(db: SqliteDatabase): AppliedMigration[] {
  if (!hasTable(db)) return [];
  return db.all<AppliedMigration>(
    `SELECT namespace, version, name, checksum, applied_at AS appliedAt, duration_ms AS durationMs
     FROM _forge_migrations ORDER BY namespace, version`,
  );
}

/** The current version of every namespace present in the database. */
export function schemaVersions(db: SqliteDatabase): Record<string, number> {
  const versions: Record<string, number> = {};
  for (const row of appliedMigrations(db)) versions[row.namespace] = Math.max(versions[row.namespace] ?? 0, row.version);
  return versions;
}

/** The versions this code understands, for comparison with a database or a backup. */
export function supportedVersions(sets: readonly MigrationSet[]): Record<string, number> {
  return Object.fromEntries(sets.map((set) => [set.namespace, set.migrations.length]));
}

/** Work out what would run, and refuse databases this code must not touch. Changes nothing. */
export function planMigrations(db: SqliteDatabase, sets: readonly MigrationSet[]): PlannedMigration[] {
  const applied = appliedMigrations(db);
  const plan: PlannedMigration[] = [];
  const seen = new Set<string>();
  for (const set of sets) {
    if (seen.has(set.namespace)) throw new ForgeError('MIGRATION_INVALID', `Two migration sets use the namespace "${set.namespace}".`);
    seen.add(set.namespace);
    set.migrations.forEach((migration, i) => {
      if (migration.version !== i + 1) {
        throw new ForgeError('MIGRATION_INVALID', `Migrations for "${set.namespace}" must be numbered 1, 2, 3… without gaps.`);
      }
    });
    const done = applied.filter((row) => row.namespace === set.namespace);
    const newest = done.at(-1)?.version ?? 0;
    if (newest > set.migrations.length) {
      throw new ForgeError(
        'SCHEMA_TOO_NEW',
        `The database has "${set.namespace}" at version ${newest}, but this application understands up to ${set.migrations.length}.`,
        { category: 'conflict', hint: 'Run the newer version of the application, or restore an older backup.' },
      );
    }
    for (const row of done) {
      const migration = set.migrations[row.version - 1]!;
      if (checksum(migration) !== row.checksum) {
        throw new ForgeError('MIGRATION_CHANGED', `Migration ${set.namespace}/${row.version} "${row.name}" was edited after it was applied.`, {
          category: 'conflict',
          hint: 'Restore the original migration and add a new one with the change.',
        });
      }
    }
    for (const migration of set.migrations.slice(newest)) {
      plan.push({ namespace: set.namespace, version: migration.version, name: migration.name });
    }
  }
  return plan;
}

export interface MigrateOptions {
  clock?: Clock;
  onEvent?: (event: MigrationEvent) => void;
}

/**
 * Apply pending migrations, each in its own transaction. A failure leaves the database at the
 * last good version. Concurrent processes are serialised by SQLite's write lock.
 */
export function migrate(db: SqliteDatabase, sets: readonly MigrationSet[], options: MigrateOptions = {}): PlannedMigration[] {
  const clock = options.clock ?? systemClock;
  const plan = planMigrations(db, sets);
  if (plan.length === 0) return [];
  const bySet = new Map(sets.map((set) => [set.namespace, set]));
  const done: PlannedMigration[] = [];
  // Rebuilding a referenced table needs enforcement off, and it cannot change inside a transaction.
  // foreign_key_check below verifies the result before every commit.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (const step of plan) {
      const migration = bySet.get(step.namespace)!.migrations[step.version - 1]!;
      options.onEvent?.({ type: 'migration.started', ...step });
      const t0 = performance.now();
      try {
        const applied = db.transaction(() => {
          db.exec(TABLE);
          const raced = db.get('SELECT 1 AS found FROM _forge_migrations WHERE namespace = ? AND version = ?', [step.namespace, step.version]);
          if (raced) return false;
          if (typeof migration.up === 'string') db.exec(migration.up);
          else migration.up(db);
          const broken = db.all('PRAGMA foreign_key_check');
          if (broken.length > 0) throw new ForgeError('MIGRATION_BROKE_REFERENCES', `${broken.length} rows would refer to missing parents.`);
          db.run('INSERT INTO _forge_migrations VALUES (?, ?, ?, ?, ?, ?)', [
            step.namespace, step.version, step.name, checksum(migration), new Date(clock.now()).toISOString(), performance.now() - t0,
          ]);
          return true;
        });
        if (applied) {
          done.push(step);
          options.onEvent?.({ type: 'migration.applied', ...step, durationMs: performance.now() - t0 });
        }
      } catch (error) {
        options.onEvent?.({ type: 'migration.failed', ...step, error: errorMessage(error) });
        throw new ForgeError('MIGRATION_FAILED', `Migration ${step.namespace}/${step.version} "${step.name}" failed and was rolled back: ${errorMessage(error)}`, {
          cause: error,
          retryable: error instanceof ForgeError && error.retryable,
          details: { ...step },
        });
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return done;
}
