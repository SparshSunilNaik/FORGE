import { existsSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { capabilityKey, defineCapability, type Capability } from '@forge-foundation/core';
import { openDatabase, type SqliteDatabase } from './database.ts';
import { migrate, planMigrations, schemaVersions, type MigrationSet } from './migrations.ts';
import { VERSION } from './version.ts';

export * from './database.ts';
export * from './migrations.ts';
export * from './transfer.ts';
export { VERSION };

export const Storage = capabilityKey<SqliteDatabase>('storage');

const KEEP_SAFETY_COPIES = 3;

/** Copy a database that already holds data before changing its schema. Keeps the newest few copies. */
function safetyCopy(db: SqliteDatabase): string | undefined {
  if (db.path === ':memory:' || Object.keys(schemaVersions(db)).length === 0) return undefined;
  const dir = dirname(db.path);
  const prefix = `${basename(db.path)}.pre-migration-`;
  const target = join(dir, `${prefix}${new Date().toISOString().replace(/[:.]/g, '-')}`);
  if (!existsSync(target)) db.snapshotTo(target);
  const copies = readdirSync(dir).filter((name) => name.startsWith(prefix)).sort();
  for (const old of copies.slice(0, -KEEP_SAFETY_COPIES)) rmSync(join(dir, old));
  return target;
}

export interface StorageCapabilityOptions {
  path: string;
  /** Every migration set the application uses. They run before anything else starts. */
  migrations: readonly MigrationSet[];
  busyTimeoutMs?: number;
}

export function storageCapability(options: StorageCapabilityOptions): Capability<SqliteDatabase> {
  return defineCapability({
    key: Storage,
    version: VERSION,
    description: 'SQLite storage',
    setup: ({ logger, clock }) => {
      const db = openDatabase({ path: options.path, ...(options.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: options.busyTimeoutMs }) });
      try {
        if (planMigrations(db, options.migrations).length > 0) {
          const copy = safetyCopy(db);
          if (copy) logger.info('Saved a copy of the database before migrating', { path: copy });
          migrate(db, options.migrations, { clock, onEvent: ({ type, ...event }) => logger[type === 'migration.failed' ? 'error' : 'info'](type, event) });
        }
      } catch (error) {
        db.close();
        throw error;
      }
      return db;
    },
    stop: (db) => db.close(),
    health: (db) => {
      db.get('SELECT 1 AS ok');
      return { status: 'ok', data: { schema: schemaVersions(db) } };
    },
  });
}
