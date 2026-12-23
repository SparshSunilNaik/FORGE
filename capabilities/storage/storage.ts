import type { Capability } from '@forge-foundation/core';
import { storageCapability, type SqliteDatabase } from '@forge-foundation/storage';
import { z } from 'zod';
import { migrations as own } from '../migrations.ts';
import { inData, type FoundationSettings, type Shared } from './foundation.ts';

export const settings = z
  .strictObject({
    /** File name inside the data folder. */
    file: z.string().regex(/^[\w.-]+$/, 'must be a plain file name').default('app.db'),
    busyTimeoutMs: z.number().int().positive().default(5_000),
  })
  .prefault({});

type Needs = FoundationSettings & { storage: z.output<typeof settings> };

export const allMigrations = (shared: Shared) => [...shared.migrations, ...own];
export const databasePath = (all: Needs) => inData(all, all.storage.file);

export function create(all: Needs, shared: Shared): Capability<SqliteDatabase> {
  return storageCapability({ path: databasePath(all), busyTimeoutMs: all.storage.busyTimeoutMs, migrations: allMigrations(shared) });
}
