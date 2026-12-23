import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Clock, IdSource, LogLevel, Logger } from '@forge-foundation/core';
import { migrate, openDatabase, type MigrationSet, type SqliteDatabase } from '@forge-foundation/storage';

export { VERSION } from './version.ts';

/** The part of `node:test`'s context that these helpers use. */
export interface Cleanup {
  after(fn: () => void | Promise<void>): void;
}

const cleanups = new WeakMap<Cleanup, Array<() => void | Promise<void>>>();

/**
 * Undo something after the test, last registered first, so that an application stops before its
 * folder is deleted. `node:test` itself runs `after` hooks in the other order and skips the rest
 * when one fails; here all of them run, and then the first error is reported.
 */
export function onCleanup(t: Cleanup, fn: () => void | Promise<void>): void {
  const existing = cleanups.get(t);
  if (existing) return void existing.push(fn);
  const stack = [fn];
  cleanups.set(t, stack);
  t.after(async () => {
    const errors: unknown[] = [];
    for (let next = stack.pop(); next; next = stack.pop()) {
      try {
        await next();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw errors[0];
  });
}

/** A clock that moves only when told to. */
export class ManualClock implements Clock {
  #now: number;
  constructor(start: number | string = '2026-01-01T00:00:00.000Z') {
    this.#now = typeof start === 'number' ? start : Date.parse(start);
  }
  now(): number {
    return this.#now;
  }
  advance(ms: number): void {
    this.#now += ms;
  }
}

/** `job_1`, `job_2`, `apr_1`… */
export function sequentialIds(): IdSource {
  const counts = new Map<string, number>();
  return (prefix) => {
    const next = (counts.get(prefix) ?? 0) + 1;
    counts.set(prefix, next);
    return `${prefix}_${next}`;
  };
}

/** A private directory that is removed after the test. */
export function tempDir(t: Cleanup, prefix = 'forge-test-'): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  // Windows can hold files briefly after a process ends.
  onCleanup(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

/** A migrated database. In memory unless a path is given. */
export function testDatabase(t: Cleanup, migrations: readonly MigrationSet[] = [], path = ':memory:'): SqliteDatabase {
  const db = openDatabase({ path });
  onCleanup(t, () => db.close());
  migrate(db, migrations);
  return db;
}

export interface CapturedLog {
  level: LogLevel;
  message: string;
  fields: Record<string, unknown>;
}

/** Collects raw log calls, before any redaction. */
export function captureLogger(): Logger & { records: CapturedLog[] } {
  const records: CapturedLog[] = [];
  const make = (bindings: Record<string, unknown>): Logger => {
    const write = (level: LogLevel) => (message: string, fields: Record<string, unknown> = {}) =>
      void records.push({ level, message, fields: { ...bindings, ...fields } });
    return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error'), child: (extra) => make({ ...bindings, ...extra }) };
  };
  return Object.assign(make({}), { records });
}

export type Truthy<T> = Exclude<T, false | 0 | '' | null | undefined>;

/** Poll until `check` returns something truthy. Prefer awaiting an event where one exists. */
export async function waitFor<T>(check: () => T | Promise<T>, options: { timeoutMs?: number; what?: string } = {}): Promise<Truthy<T>> {
  const timeout = options.timeoutMs ?? 5_000;
  const deadline = Date.now() + timeout;
  while (true) {
    const value = await check();
    if (value) return value as Truthy<T>;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${options.what ?? 'a condition'}.`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
