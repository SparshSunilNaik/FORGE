import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { ForgeError, sleep } from '@forge-foundation/core';

export type SqlValue = null | number | bigint | string | Uint8Array;
export type SqlParams = readonly SqlValue[] | Record<string, SqlValue>;
export type Row = Record<string, SqlValue>;

export interface OpenOptions {
  /** A file path, or ":memory:". */
  path: string;
  readOnly?: boolean;
  /** How long SQLite waits for another connection's lock before failing. */
  busyTimeoutMs?: number;
  /** Fail rather than create a new, empty database. */
  mustExist?: boolean;
}

const BUSY = 5;
const LOCKED = 6;
const CONSTRAINT = 19;
const CORRUPT = 11;
const NOT_A_DATABASE = 26;
const FULL = 13;

function translate(error: unknown): unknown {
  const code = (error as { errcode?: number })?.errcode;
  if (typeof code !== 'number') return error;
  const primary = code & 0xff;
  const message = (error as Error).message;
  if (primary === BUSY || primary === LOCKED) {
    return new ForgeError('STORAGE_BUSY', 'The database is locked by another connection.', { category: 'unavailable', retryable: true, cause: error });
  }
  if (primary === CONSTRAINT) return new ForgeError('STORAGE_CONSTRAINT', message, { category: 'conflict', cause: error });
  if (primary === CORRUPT || primary === NOT_A_DATABASE) {
    return new ForgeError('STORAGE_CORRUPT', 'The database file is damaged or is not a SQLite database.', {
      category: 'internal',
      cause: error,
      hint: 'Restore a verified backup to a new location.',
    });
  }
  if (primary === FULL) return new ForgeError('STORAGE_FULL', 'The disk is full.', { category: 'limit', cause: error });
  return new ForgeError('STORAGE_ERROR', message, { category: 'internal', cause: error });
}

/**
 * One SQLite connection.
 *
 * Calls are synchronous because SQLite runs in-process: a transaction body cannot interleave
 * with other work on the same connection. Keep transactions short, since they block the event loop.
 */
export class SqliteDatabase {
  readonly path: string;
  readonly readOnly: boolean;
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();
  #depth = 0;

  constructor(options: OpenOptions) {
    const memory = options.path === ':memory:';
    this.path = memory ? options.path : resolve(options.path);
    this.readOnly = options.readOnly ?? false;
    if (!memory) {
      if ((options.mustExist || this.readOnly) && !existsSync(this.path)) {
        throw new ForgeError('STORAGE_NOT_FOUND', `No database at ${this.path}.`, { category: 'not_found' });
      }
      if (!this.readOnly) mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    }
    const created = !memory && !existsSync(this.path);
    try {
      this.#db = new DatabaseSync(this.path, { readOnly: this.readOnly, enableForeignKeyConstraints: true });
    } catch (error) {
      throw translate(error);
    }
    try {
      this.#db.exec(`PRAGMA busy_timeout = ${Math.trunc(options.busyTimeoutMs ?? 5_000)};`);
      // Do not trust functions or views that a crafted database file may define.
      this.#db.exec('PRAGMA trusted_schema = OFF;');
      if (!this.readOnly) {
        if (created && process.platform !== 'win32') chmodSync(this.path, 0o600);
        if (!memory) this.#useWal(options.busyTimeoutMs ?? 5_000);
      }
      this.#db.prepare('SELECT count(*) FROM sqlite_schema').get();
    } catch (error) {
      this.#db.close();
      throw translate(error);
    }
  }

  /**
   * The first switch to write-ahead logging needs the file to itself, and SQLite then reports a
   * lock at once instead of waiting for the busy timeout. So wait here, when processes start together.
   */
  #useWal(timeoutMs: number): void {
    const deadline = Date.now() + timeoutMs;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (true) {
      try {
        this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
        return;
      } catch (error) {
        if (((error as { errcode?: number }).errcode ?? 0) % 256 !== 5 || Date.now() >= deadline) throw error;
        Atomics.wait(pause, 0, 0, 5 + Math.random() * 15);
      }
    }
  }

  get isOpen(): boolean {
    return this.#db.isOpen;
  }

  get inTransaction(): boolean {
    return this.#depth > 0;
  }

  #run<T>(sql: string, use: (statement: StatementSync) => T): T {
    if (!this.#db.isOpen) throw new ForgeError('STORAGE_CLOSED', 'The database is closed.', { category: 'unavailable' });
    try {
      let statement = this.#statements.get(sql);
      if (!statement) {
        statement = this.#db.prepare(sql);
        if (this.#statements.size >= 200) this.#statements.delete(this.#statements.keys().next().value!);
        this.#statements.set(sql, statement);
      }
      return use(statement);
    } catch (error) {
      throw translate(error);
    }
  }

  /** Run one or more statements that take no parameters. */
  exec(sql: string): void {
    if (!this.#db.isOpen) throw new ForgeError('STORAGE_CLOSED', 'The database is closed.', { category: 'unavailable' });
    try {
      this.#db.exec(sql);
    } catch (error) {
      throw translate(error);
    }
  }

  run(sql: string, params: SqlParams = []): { changes: number; lastInsertRowid: number | bigint } {
    const result = this.#run(sql, (statement) =>
      Array.isArray(params) ? statement.run(...(params as SQLInputValue[])) : statement.run(params as Record<string, SQLInputValue>),
    );
    return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
  }

  get<T = Row>(sql: string, params: SqlParams = []): T | undefined {
    return this.#run(sql, (statement) =>
      Array.isArray(params) ? statement.get(...(params as SQLInputValue[])) : statement.get(params as Record<string, SQLInputValue>),
    ) as T | undefined;
  }

  all<T = Row>(sql: string, params: SqlParams = []): T[] {
    return this.#run(sql, (statement) =>
      Array.isArray(params) ? statement.all(...(params as SQLInputValue[])) : statement.all(params as Record<string, SQLInputValue>),
    ) as T[];
  }

  /**
   * Run `fn` atomically. Nested calls use savepoints. The body must be synchronous:
   * awaiting inside would let unrelated work join the transaction.
   */
  transaction<T>(fn: () => T, mode: 'immediate' | 'deferred' = 'immediate'): T {
    const nested = this.#depth > 0;
    const name = `forge_sp_${this.#depth}`;
    this.exec(nested ? `SAVEPOINT ${name}` : `BEGIN ${mode.toUpperCase()}`);
    this.#depth++;
    try {
      const result = fn();
      if (result instanceof Promise) {
        result.catch(() => {});
        throw new ForgeError('STORAGE_ASYNC_TRANSACTION', 'A transaction body must not be asynchronous.', { category: 'internal' });
      }
      this.exec(nested ? `RELEASE ${name}` : 'COMMIT');
      return result;
    } catch (error) {
      // SQLite may already have rolled back, for example when the disk is full.
      if (this.#db.isOpen && this.#db.isTransaction) {
        this.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
      }
      throw error;
    } finally {
      this.#depth--;
    }
  }

  /** Repeat a whole transaction when another connection holds the lock beyond the busy timeout. */
  async transactionWithRetry<T>(fn: () => T, options: { attempts?: number; baseDelayMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    const attempts = options.attempts ?? 5;
    for (let attempt = 1; ; attempt++) {
      try {
        return this.transaction(fn);
      } catch (error) {
        if (!(error instanceof ForgeError) || !error.retryable || attempt >= attempts) throw error;
        await sleep((options.baseDelayMs ?? 20) * 2 ** (attempt - 1) * (0.5 + Math.random()), options.signal);
      }
    }
  }

  /** SQLite's own structural check plus foreign keys. An empty list means healthy. */
  integrityProblems(): string[] {
    const structural = this.all<{ integrity_check: string }>('PRAGMA integrity_check')
      .map((row) => row.integrity_check)
      .filter((line) => line !== 'ok');
    const foreign = this.all<{ table: string; rowid: number; parent: string }>('PRAGMA foreign_key_check').map(
      (row) => `${row.table} row ${row.rowid} refers to a missing ${row.parent}`,
    );
    return [...structural, ...foreign];
  }

  /** Write a compact, transactionally consistent copy. Safe while other connections read and write. */
  snapshotTo(path: string): void {
    const target = resolve(path);
    if (existsSync(target)) throw new ForgeError('STORAGE_EXISTS', `${target} already exists.`, { category: 'conflict' });
    this.run('VACUUM INTO ?', [target]);
    if (process.platform !== 'win32') chmodSync(target, 0o600);
  }

  close(): void {
    if (!this.#db.isOpen) return;
    this.#statements.clear();
    if (!this.readOnly && this.path !== ':memory:') {
      try {
        this.#db.exec('PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Another connection is active. The log stays valid and is replayed on next open.
      }
    }
    this.#db.close();
  }
}

export function openDatabase(options: OpenOptions): SqliteDatabase {
  return new SqliteDatabase(options);
}
