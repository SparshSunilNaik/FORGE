import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createBackup, listBackups, pruneBackups, readBackup, restoreBackup, verifyBackup } from '@forge-foundation/backup';
import { openDatabase, type MigrationSet } from '@forge-foundation/storage';
import { ManualClock, tempDir, testDatabase } from '@forge-foundation/testing';

const set: MigrationSet = { namespace: 'app', migrations: [{ version: 1, name: 'n', up: 'CREATE TABLE n (v TEXT) STRICT' }] };

function setup(t: TestContext) {
  const dir = tempDir(t);
  const db = testDatabase(t, [set], join(dir, 'app.db'));
  db.run("INSERT INTO n VALUES ('one')");
  return { dir, db, backups: join(dir, 'backups') };
}
const values = (path: string) => {
  const db = openDatabase({ path, readOnly: true });
  try {
    return db.all<{ v: string }>('SELECT v FROM n ORDER BY v').map((row) => row.v);
  } finally {
    db.close();
  }
};

test('restore drill: a backup of a live database restores exactly', async (t) => {
  const { dir, db, backups } = setup(t);
  const backup = await createBackup(db, { dir: backups, label: 'before change' });
  db.run("INSERT INTO n VALUES ('two')");
  assert.deepEqual(backup.manifest.schema, { app: 1 });
  const { destination } = await restoreBackup({ backup: backup.manifestPath, destination: join(dir, 'restored.db'), supported: { app: 1 } });
  assert.deepEqual(values(destination), ['one']);
  assert.deepEqual(values(db.path), ['one', 'two'], 'the live database is untouched');
});

test('an existing database is never replaced without consent, and is kept when it is', async (t) => {
  const { db, backups } = setup(t);
  const backup = await createBackup(db, { dir: backups });
  db.run("INSERT INTO n VALUES ('two')");
  await assert.rejects(restoreBackup({ backup: backup.path, destination: db.path }), { code: 'RESTORE_DESTINATION_EXISTS' });
  assert.deepEqual(values(db.path), ['one', 'two']);
  db.close();
  const result = await restoreBackup({ backup: backup.path, destination: db.path, replace: true });
  assert.deepEqual(values(db.path), ['one']);
  assert.deepEqual(values(result.previous!), ['one', 'two']);
});

test('damage is detected before anything is written', async (t) => {
  const { dir, db, backups } = setup(t);
  const target = join(dir, 'out.db');
  const flipped = await createBackup(db, { dir: backups });
  const bytes = readFileSync(flipped.path);
  bytes[bytes.length - 10]! ^= 0xff;
  writeFileSync(flipped.path, bytes);
  await assert.rejects(restoreBackup({ backup: flipped.path, destination: target }), /checksum/);
  const short = await createBackup(db, { dir: backups });
  truncateSync(short.path, 100);
  await assert.rejects(verifyBackup(short.path), /size/);
  assert.ok(!existsSync(target));
});

test('a newer or unknown schema is refused', async (t) => {
  const { dir, db, backups } = setup(t);
  const { path } = await createBackup(db, { dir: backups });
  for (const supported of [{ app: 0 }, {}] as Array<Record<string, number>>) {
    await assert.rejects(restoreBackup({ backup: path, destination: join(dir, 'x.db'), supported }), { code: 'RESTORE_INCOMPATIBLE' });
  }
});

test('a manifest cannot point outside its folder', async (t) => {
  const { db, backups } = setup(t);
  const backup = await createBackup(db, { dir: backups });
  for (const file of ['../app.db', '/etc/passwd', '..\\app.db']) {
    writeFileSync(backup.manifestPath, JSON.stringify({ ...backup.manifest, file }));
    assert.throws(() => readBackup(backup.path), { code: 'BACKUP_INVALID' });
  }
});

test('retention removes only old backups of the same database', async (t) => {
  const { dir, db, backups } = setup(t);
  const clock = new ManualClock();
  const other = testDatabase(t, [set], join(dir, 'other.db'));
  await createBackup(other, { dir: backups, clock });
  for (let i = 0; i < 4; i++) {
    clock.advance(86_400_000);
    await createBackup(db, { dir: backups, clock });
  }
  writeFileSync(join(backups, 'holiday.jpg'), 'mine');
  writeFileSync(join(backups, 'notes.backup.json'), '{"not": "ours"}');
  assert.equal(pruneBackups(backups, 'app.db', { keep: 2 }, { clock, dryRun: true }).length, 2);
  assert.equal(listBackups(backups).length, 5);
  assert.equal(pruneBackups(backups, 'app.db', { keep: 2, maxAgeDays: 2.5 }, { clock }).length, 1);
  pruneBackups(backups, 'app.db', { keep: 1 }, { clock });
  const left = listBackups(backups).map((backup) => backup.manifest.source).sort();
  assert.deepEqual(left, ['app.db', 'other.db']);
  assert.ok(readdirSync(backups).includes('holiday.jpg') && readdirSync(backups).includes('notes.backup.json'));
  assert.throws(() => pruneBackups(backups, 'app.db', { keep: 0 }), { code: 'RETENTION_INVALID' });
});

test('a damaged source database is not backed up as if it were fine', async (t) => {
  const { db, backups } = setup(t);
  db.exec('PRAGMA foreign_keys = OFF; CREATE TABLE c (n INTEGER REFERENCES p (id)); CREATE TABLE p (id INTEGER PRIMARY KEY); INSERT INTO c VALUES (5);');
  await assert.rejects(createBackup(db, { dir: backups }), { code: 'BACKUP_SOURCE_DAMAGED' });
  assert.deepEqual(readdirSync(backups), []);
});
