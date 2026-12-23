import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '@forge-foundation/core';
import {
  appliedMigrations, exportData, importData, migrate, openDatabase, planMigrations, schemaVersions, storageCapability, type MigrationEvent, type MigrationSet,
} from '@forge-foundation/storage';
import { onCleanup, tempDir, testDatabase } from '@forge-foundation/testing';

const run = promisify(execFile);
const v1: MigrationSet = {
  namespace: 'app',
  migrations: [{ version: 1, name: 'notes', up: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT; CREATE TABLE tags (note_id INTEGER NOT NULL REFERENCES notes (id), tag TEXT) STRICT;' }],
};
const v2: MigrationSet = { ...v1, migrations: [...v1.migrations, { version: 2, name: 'stars', up: 'ALTER TABLE notes ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;' }] };

test('a new file database is private, uses WAL and enforces foreign keys', (t) => {
  const db = testDatabase(t, [v1], join(tempDir(t), 'deep', 'app.db'));
  assert.equal(db.get<{ journal_mode: string }>('PRAGMA journal_mode')!.journal_mode, 'wal');
  assert.throws(() => db.run('INSERT INTO tags VALUES (99, ?)', ['x']), { code: 'STORAGE_CONSTRAINT', category: 'conflict' });
  if (process.platform !== 'win32') assert.equal(statSync(db.path).mode & 0o777, 0o600);
});

test('upgrading keeps data, is repeatable and reports each step', (t) => {
  const db = testDatabase(t, [v1]);
  db.run('INSERT INTO notes (body) VALUES (?)', ['keep me']);
  const events: MigrationEvent[] = [];
  assert.deepEqual(planMigrations(db, [v2]), [{ namespace: 'app', version: 2, name: 'stars' }]);
  migrate(db, [v2], { onEvent: (event) => events.push(event) });
  assert.deepEqual(events.map((event) => event.type), ['migration.started', 'migration.applied']);
  assert.deepEqual({ ...db.get('SELECT body, starred FROM notes')! }, { body: 'keep me', starred: 0 });
  assert.deepEqual(migrate(db, [v2]), []);
  assert.deepEqual(schemaVersions(db), { app: 2 });
});

test('a failed migration rolls back completely and can be corrected', (t) => {
  const db = testDatabase(t, [v1]);
  const broken: MigrationSet = { ...v1, migrations: [...v1.migrations, { version: 2, name: 'bad', up: 'CREATE TABLE half (id INTEGER); INSERT INTO nowhere VALUES (1);' }] };
  assert.throws(() => migrate(db, [broken]), { code: 'MIGRATION_FAILED' });
  assert.equal(db.get("SELECT 1 FROM sqlite_schema WHERE name = 'half'"), undefined);
  assert.deepEqual(schemaVersions(db), { app: 1 });
  assert.equal(db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')!.foreign_keys, 1, 'enforcement is back on');
  migrate(db, [v2]);
  assert.deepEqual(schemaVersions(db), { app: 2 });
});

test('a migration that orphans rows is refused', (t) => {
  const db = testDatabase(t, [v1]);
  db.exec("INSERT INTO notes VALUES (1, 'a'); INSERT INTO tags VALUES (1, 't');");
  const orphan: MigrationSet = { ...v1, migrations: [...v1.migrations, { version: 2, name: 'orphan', up: 'DELETE FROM notes;' }] };
  assert.throws(() => migrate(db, [orphan]), { code: 'MIGRATION_FAILED' });
  assert.equal(db.all('SELECT * FROM notes').length, 1);
});

test('edited history, gaps and databases from the future are refused', (t) => {
  const db = testDatabase(t, [v2]);
  assert.throws(() => migrate(db, [v1]), { code: 'SCHEMA_TOO_NEW' });
  const edited: MigrationSet = { ...v1, migrations: [{ ...v1.migrations[0]!, up: 'CREATE TABLE other (x);' }, v2.migrations[1]!] };
  assert.throws(() => migrate(db, [edited]), { code: 'MIGRATION_CHANGED' });
  assert.throws(() => migrate(db, [{ namespace: 'x', migrations: [{ version: 2, name: 'gap', up: '' }] }]), { code: 'MIGRATION_INVALID' });
  assert.equal(appliedMigrations(db).length, 2);
});

test('transactions roll back, nest, and refuse async bodies', (t) => {
  const db = testDatabase(t, [v1]);
  assert.throws(() => db.transaction(() => { db.run("INSERT INTO notes (body) VALUES ('x')"); throw new Error('stop'); }), /stop/);
  db.transaction(() => {
    db.run("INSERT INTO notes (body) VALUES ('outer')");
    assert.throws(() => db.transaction(() => { db.run("INSERT INTO notes (body) VALUES ('inner')"); throw new Error('inner'); }), /inner/);
  });
  assert.deepEqual(db.all<{ body: string }>('SELECT body FROM notes').map((row) => row.body), ['outer']);
  assert.throws(() => db.transaction(async () => db.run("INSERT INTO notes (body) VALUES ('async')")), { code: 'STORAGE_ASYNC_TRANSACTION' });
  assert.equal(db.all('SELECT * FROM notes').length, 1);
  assert.equal(db.inTransaction, false);
});

test('readers see a consistent state while a writer is active; a second writer gets a retryable error', async (t) => {
  const path = join(tempDir(t), 'a.db');
  const a = testDatabase(t, [v1], path);
  const b = openDatabase({ path, busyTimeoutMs: 10 });
  onCleanup(t, () => b.close());
  a.transaction(() => {
    a.run("INSERT INTO notes (body) VALUES ('pending')");
    assert.equal(b.all('SELECT * FROM notes').length, 0);
    assert.throws(() => b.run("INSERT INTO notes (body) VALUES ('blocked')"), { code: 'STORAGE_BUSY', retryable: true });
  });
  assert.equal(b.all('SELECT * FROM notes').length, 1);
  // Lock from a, release it shortly after, and let b retry past it.
  a.exec('BEGIN IMMEDIATE');
  setTimeout(() => a.exec('COMMIT'), 40);
  await b.transactionWithRetry(() => b.run("INSERT INTO notes (body) VALUES ('retried')"), { attempts: 10 });
  assert.equal(a.all('SELECT * FROM notes').length, 2);
});

const child = (body: string) => run(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `import { openDatabase, migrate } from '@forge-foundation/storage'; ${body}`], { cwd: import.meta.dirname });

test('several processes can migrate and write the same database', async (t) => {
  const path = join(tempDir(t), 'shared.db');
  const code = `const db = openDatabase({ path: ${JSON.stringify(path)} });
    migrate(db, [{ namespace: 'p', migrations: [{ version: 1, name: 'n', up: 'CREATE TABLE n (v INTEGER)' }] }]);
    for (let i = 0; i < 50; i++) await db.transactionWithRetry(() => db.run('INSERT INTO n VALUES (?)', [i]));
    db.close();`;
  await Promise.all([1, 2, 3, 4].map(() => child(code)));
  const db = openDatabase({ path, mustExist: true });
  onCleanup(t, () => db.close());
  assert.equal(db.get<{ n: number }>('SELECT count(*) AS n FROM n')!.n, 200);
  assert.deepEqual(db.integrityProblems(), []);
});

test('many processes can open a new database at the same instant', async (t) => {
  // Without the wait in the constructor, about a quarter of these openings fail at once.
  const dir = tempDir(t);
  const start = Date.now() + 1000;
  const code = `for (let i = 0; i < 20; i++) {
    while (Date.now() < ${start} + i * 40);
    openDatabase({ path: ${JSON.stringify(dir)} + '/' + i + '.db' }).close();
  }`;
  await Promise.all(Array.from({ length: 6 }, () => child(code)));
});

test('opening waits for a process that holds a new database, up to the busy timeout', async (t) => {
  const path = join(tempDir(t), 'busy.db');
  const holder = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(${JSON.stringify(path)}); db.exec('CREATE TABLE a (b); BEGIN EXCLUSIVE');
    process.stdout.write('held'); setTimeout(() => { db.exec('COMMIT'); db.close(); }, 1000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = once(holder, 'exit');
  await once(holder.stdout, 'data');
  assert.throws(() => openDatabase({ path, busyTimeoutMs: 50 }), { code: 'STORAGE_BUSY' });
  const db = openDatabase({ path });
  assert.equal(db.get<{ mode: string }>('SELECT journal_mode AS mode FROM pragma_journal_mode')!.mode, 'wal');
  db.close();
  await ended;
});

test('committed rows survive a killed process and uncommitted ones do not', async (t) => {
  const path = join(tempDir(t), 'crash.db');
  await child(`const db = openDatabase({ path: ${JSON.stringify(path)} });
    db.exec('CREATE TABLE n (v TEXT)'); db.run("INSERT INTO n VALUES ('committed')");
    db.exec('BEGIN'); db.run("INSERT INTO n VALUES ('uncommitted')"); process.kill(process.pid, 'SIGKILL');`).catch(() => {});
  const db = openDatabase({ path, mustExist: true });
  onCleanup(t, () => db.close());
  assert.deepEqual(db.all<{ v: string }>('SELECT v FROM n').map((row) => row.v), ['committed']);
  assert.deepEqual(db.integrityProblems(), []);
});

test('export and import round-trip every type, and refuse mismatches', (t) => {
  const set: MigrationSet = { namespace: 'x', migrations: [{ version: 1, name: 't', up: 'CREATE TABLE child (p INTEGER REFERENCES parent (id)); CREATE TABLE parent (id INTEGER PRIMARY KEY, s TEXT, r REAL, b BLOB, n TEXT);' }] };
  const source = testDatabase(t, [set]);
  source.run('INSERT INTO parent VALUES (1, ?, 1.5, ?, NULL)', ['héllo\u0000', new Uint8Array([0, 255])]);
  source.run('INSERT INTO child VALUES (1)');
  const dump = JSON.parse(JSON.stringify(exportData(source)));
  const target = testDatabase(t, [set]);
  assert.deepEqual(importData(target, dump), { child: 1, parent: 1 });
  assert.deepEqual(target.all('SELECT * FROM parent'), source.all('SELECT * FROM parent'));
  assert.throws(() => importData(target, dump), { code: 'IMPORT_NOT_EMPTY' });
  assert.throws(() => importData(testDatabase(t, []), dump), { code: 'IMPORT_INCOMPATIBLE' });
  assert.throws(() => importData(target, {} as never), { code: 'IMPORT_INVALID' });
});

test('a damaged file, a missing file and a closed handle give clear errors', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'junk.db'), 'this is not a database, not even slightly'.repeat(50));
  assert.throws(() => openDatabase({ path: join(dir, 'junk.db') }), { code: 'STORAGE_CORRUPT' });
  assert.throws(() => openDatabase({ path: join(dir, 'none.db'), mustExist: true }), { code: 'STORAGE_NOT_FOUND' });
  assert.ok(!existsSync(join(dir, 'none.db')));
  const db = openDatabase({ path: ':memory:' });
  db.close();
  db.close();
  assert.throws(() => db.get('SELECT 1'), { code: 'STORAGE_CLOSED' });
});

test('the capability copies existing data before migrating it, and keeps few copies', async (t) => {
  const dir = tempDir(t);
  const path = join(dir, 'app.db');
  const boot = async (sets: MigrationSet[]) => {
    const app = createApp({ name: 't', version: '1.0.0', capabilities: [storageCapability({ path, migrations: sets })] });
    await app.start();
    await app.stop();
  };
  const copies = () => readdirSync(dir).filter((name) => name.includes('pre-migration'));
  await boot([v1]);
  assert.equal(copies().length, 0, 'nothing to protect in a new database');
  await boot([v2]);
  assert.equal(copies().length, 1);
  const copy = openDatabase({ path: join(dir, copies()[0]!), readOnly: true });
  onCleanup(t, () => copy.close());
  assert.deepEqual(schemaVersions(copy), { app: 1 });
  await boot([v2]);
  assert.equal(copies().length, 1);
});
