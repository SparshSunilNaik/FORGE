import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ForgeError } from '@forge-foundation/core';

export interface InstanceInfo {
  pid: number;
  startedAt: string;
  state: 'running' | 'stopped';
  [extra: string]: unknown;
}

export interface InstanceLock {
  readonly path: string;
  /** Set when the previous holder exited without releasing. */
  readonly previousCrash: InstanceInfo | undefined;
  /** Publish facts about this instance, such as its URL, next to the lock. */
  update(extra: Record<string, unknown>): void;
  release(): void;
}

const infoPath = (path: string) => `${path}.json`;

/** What the holder of a lock published. Never proof that it is alive: use `isLocked` for that. */
export function readInstanceInfo(path: string): InstanceInfo | undefined {
  try {
    return JSON.parse(readFileSync(infoPath(resolve(path)), 'utf8')) as InstanceInfo;
  } catch {
    return undefined;
  }
}

function openExclusive(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE;');
    return db;
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === 5) return undefined;
    throw error;
  }
}

/**
 * Prevent two copies of an application from using the same data directory.
 *
 * The lock is an exclusive SQLite transaction, which is an operating system file lock. The
 * system drops it when the process ends for any reason, so there is no stale lock to detect
 * and no process id to misjudge. The JSON file beside it is information only.
 */
export function acquireInstanceLock(path: string, extra: Record<string, unknown> = {}): InstanceLock {
  const target = resolve(path);
  mkdirSync(dirname(target), { recursive: true });
  const db = openExclusive(target);
  if (!db) {
    const holder = readInstanceInfo(target);
    throw new ForgeError('ALREADY_RUNNING', `Another instance is already running${holder ? ` (pid ${holder.pid})` : ''}.`, {
      category: 'conflict',
      hint: 'Stop the other instance, or use a different data directory.',
      ...(holder ? { details: { pid: holder.pid, startedAt: holder.startedAt } } : {}),
    });
  }
  const previous = readInstanceInfo(target);
  let info: InstanceInfo = { ...extra, pid: process.pid, startedAt: new Date().toISOString(), state: 'running' };
  const write = () => {
    const temp = `${infoPath(target)}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
    try {
      renameSync(temp, infoPath(target));
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  };
  try {
    write();
  } catch (error) {
    db.close();
    throw error;
  }
  let released = false;
  return {
    path: target,
    previousCrash: previous?.state === 'running' ? previous : undefined,
    update(more) {
      if (released) return;
      info = { ...info, ...more };
      write();
    },
    release() {
      if (released) return;
      released = true;
      info = { ...info, state: 'stopped', stoppedAt: new Date().toISOString() };
      try {
        write();
      } finally {
        db.close();
      }
    },
  };
}

/** Whether some process holds the lock right now. */
export function isLocked(path: string): boolean {
  const target = resolve(path);
  try {
    readFileSync(infoPath(target));
  } catch {
    return false;
  }
  const db = openExclusive(target);
  if (!db) return true;
  db.close();
  return false;
}
