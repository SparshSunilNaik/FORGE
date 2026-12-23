import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { ForgeError, capabilityKey, defineCapability, randomId, systemClock, type Capability, type Clock } from '@forge-foundation/core';
import { Storage, openDatabase, schemaVersions, type SqliteDatabase } from '@forge-foundation/storage';
import { z } from 'zod';
import { VERSION } from './version.ts';

export { VERSION };

const Manifest = z.object({
  format: z.literal('forge-backup'),
  formatVersion: z.literal(1),
  id: z.string(),
  createdAt: z.string(),
  /** File name of the database that was copied. Retention only considers backups of the same name. */
  source: z.string(),
  file: z.string().refine((name) => basename(name) === name && !name.includes('\\'), 'must be a plain file name'),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  schema: z.record(z.string(), z.number().int().nonnegative()),
  label: z.string().optional(),
});
export type BackupManifest = z.infer<typeof Manifest>;

export interface Backup {
  path: string;
  manifestPath: string;
  manifest: BackupManifest;
}

const MANIFEST_SUFFIX = '.backup.json';

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function syncFile(path: string): void {
  const fd = openSync(path, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export interface CreateBackupOptions {
  dir: string;
  label?: string;
  clock?: Clock;
}

/** Take a consistent snapshot of a live database, verify it, and only then publish its manifest. */
export async function createBackup(source: SqliteDatabase | string, options: CreateBackupOptions): Promise<Backup> {
  const dir = resolve(options.dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = typeof source === 'string' ? openDatabase({ path: source, mustExist: true }) : source;
  const id = randomId('bak');
  const stamp = new Date((options.clock ?? systemClock).now()).toISOString();
  const name = `${basename(db.path)}-${stamp.replace(/[:.]/g, '-')}-${id.slice(-6)}.sqlite`;
  const path = join(dir, name);
  try {
    db.snapshotTo(path);
    const copy = openDatabase({ path, readOnly: true });
    let schema: Record<string, number>;
    try {
      const problems = copy.integrityProblems();
      if (problems.length > 0) {
        throw new ForgeError('BACKUP_SOURCE_DAMAGED', `The database failed its integrity check: ${problems[0]}`, { details: { problems: problems.slice(0, 10) } });
      }
      schema = schemaVersions(copy);
    } finally {
      copy.close();
    }
    syncFile(path);
    const manifest: BackupManifest = {
      format: 'forge-backup',
      formatVersion: 1,
      id,
      createdAt: stamp,
      source: basename(db.path),
      file: name,
      bytes: statSync(path).size,
      sha256: await hashFile(path),
      schema,
      ...(options.label === undefined ? {} : { label: options.label }),
    };
    const manifestPath = `${path}${MANIFEST_SUFFIX}`;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    return { path, manifestPath, manifest };
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  } finally {
    if (typeof source === 'string') db.close();
  }
}

/** Accepts the path of either the snapshot or its manifest. */
export function readBackup(path: string): Backup {
  const manifestPath = resolve(path.endsWith(MANIFEST_SUFFIX) ? path : `${path}${MANIFEST_SUFFIX}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new ForgeError('BACKUP_NOT_FOUND', `No readable backup manifest at ${manifestPath}.`, { category: 'not_found', cause: error });
  }
  const parsed = Manifest.safeParse(raw);
  if (!parsed.success) throw new ForgeError('BACKUP_INVALID', `${manifestPath} is not a FORGE backup manifest this version can read.`, { category: 'validation' });
  return { path: join(dirname(manifestPath), parsed.data.file), manifestPath, manifest: parsed.data };
}

export function listBackups(dir: string): Backup[] {
  if (!existsSync(dir)) return [];
  const found: Backup[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(MANIFEST_SUFFIX)) continue;
    try {
      found.push(readBackup(join(dir, name)));
    } catch {
      // Unrecognised files are not ours to report on or to touch.
    }
  }
  return found.sort((a, b) => b.manifest.createdAt.localeCompare(a.manifest.createdAt));
}

/** Prove that a backup is complete and usable: size, checksum, SQLite integrity and schema versions. */
export async function verifyBackup(path: string): Promise<Backup> {
  const backup = readBackup(path);
  const bad = (why: string) => new ForgeError('BACKUP_DAMAGED', `Backup ${backup.manifest.id} is not usable: ${why}`, { category: 'conflict' });
  if (!existsSync(backup.path)) throw bad('the snapshot file is missing.');
  if (statSync(backup.path).size !== backup.manifest.bytes) throw bad('the file size does not match.');
  if ((await hashFile(backup.path)) !== backup.manifest.sha256) throw bad('the checksum does not match.');
  const db = openDatabase({ path: backup.path, readOnly: true });
  try {
    const problems = db.integrityProblems();
    if (problems.length > 0) throw bad(problems[0]!);
    const actual = schemaVersions(db);
    const same = Object.keys({ ...actual, ...backup.manifest.schema }).every((key) => actual[key] === backup.manifest.schema[key]);
    if (!same) throw bad('its schema versions differ from its manifest.');
  } finally {
    db.close();
  }
  return backup;
}

export interface RestoreOptions {
  backup: string;
  destination: string;
  /** Allow replacing an existing database. Its current content is kept beside it. */
  replace?: boolean;
  /** Highest schema version per namespace that the application understands. */
  supported?: Record<string, number>;
}

export interface RestoreResult {
  destination: string;
  backup: Backup;
  /** Where the previous database went, when one was replaced. */
  previous?: string;
}

/**
 * Verify a backup, then put a copy in place with a rename. The application using the
 * destination must be stopped first; FORGE's CLI checks that before calling this.
 */
export async function restoreBackup(options: RestoreOptions): Promise<RestoreResult> {
  const backup = await verifyBackup(options.backup);
  const destination = resolve(options.destination);
  if (destination === backup.path) throw new ForgeError('RESTORE_ONTO_BACKUP', 'The destination is the backup itself.', { category: 'validation' });
  if (options.supported) {
    for (const [namespace, version] of Object.entries(backup.manifest.schema)) {
      const limit = options.supported[namespace];
      if (limit === undefined || version > limit) {
        throw new ForgeError('RESTORE_INCOMPATIBLE', `The backup has "${namespace}" at schema version ${version}; this application understands ${limit ?? 'none'}.`, {
          category: 'conflict',
          hint: 'Restore with the application version that made the backup, or a newer one.',
        });
      }
    }
  }
  const exists = existsSync(destination);
  if (exists && !options.replace) {
    throw new ForgeError('RESTORE_DESTINATION_EXISTS', `${destination} already exists.`, {
      category: 'conflict',
      hint: 'Restore to a new path, or confirm the replacement explicitly.',
    });
  }
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const temp = `${destination}.restoring-${process.pid}`;
  let previous: string | undefined;
  try {
    copyFileSync(backup.path, temp);
    syncFile(temp);
    if ((await hashFile(temp)) !== backup.manifest.sha256) throw new ForgeError('RESTORE_COPY_FAILED', 'The copied file does not match the backup.');
    if (exists) {
      previous = `${destination}.replaced-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      // Keep the log with its database: it can hold committed rows.
      for (const suffix of ['', '-wal', '-shm']) {
        if (existsSync(destination + suffix)) renameSync(destination + suffix, previous + suffix);
      }
    } else {
      // A leftover log would be replayed into the restored file and corrupt it.
      for (const suffix of ['-wal', '-shm']) {
        if (existsSync(destination + suffix)) {
          throw new ForgeError('RESTORE_STRAY_LOG', `${destination}${suffix} exists without its database.`, { category: 'conflict', hint: 'Move it away, then restore again.' });
        }
      }
    }
    renameSync(temp, destination);
  } catch (error) {
    rmSync(temp, { force: true });
    if (previous && !existsSync(destination)) {
      for (const suffix of ['', '-wal', '-shm']) if (existsSync(previous + suffix)) renameSync(previous + suffix, destination + suffix);
    }
    throw error;
  }
  return { destination, backup, ...(previous === undefined ? {} : { previous }) };
}

export interface RetentionPolicy {
  /** Always keep at least this many of the newest backups. */
  keep: number;
  /** Beyond `keep`, delete only backups older than this. Omit to delete by count alone. */
  maxAgeDays?: number;
}

/** Delete old backups of one database. Files without a matching FORGE manifest are never touched. */
export function pruneBackups(dir: string, source: string, policy: RetentionPolicy, options: { clock?: Clock; dryRun?: boolean } = {}): Backup[] {
  if (!Number.isInteger(policy.keep) || policy.keep < 1) throw new ForgeError('RETENTION_INVALID', 'Retention must keep at least one backup.', { category: 'validation' });
  const now = (options.clock ?? systemClock).now();
  const doomed = listBackups(dir)
    .filter((backup) => backup.manifest.source === source)
    .slice(policy.keep)
    .filter((backup) => policy.maxAgeDays === undefined || now - Date.parse(backup.manifest.createdAt) > policy.maxAgeDays * 86_400_000);
  if (!options.dryRun) {
    for (const backup of doomed) {
      rmSync(backup.path, { force: true });
      rmSync(backup.manifestPath, { force: true });
    }
  }
  return doomed;
}

export interface BackupService {
  create(label?: string): Promise<Backup>;
  list(): Backup[];
  verify(path: string): Promise<Backup>;
}

export const Backups = capabilityKey<BackupService>('backup');

export function backupCapability(options: { dir: string; retention: RetentionPolicy }): Capability<BackupService> {
  return defineCapability({
    key: Backups,
    version: VERSION,
    description: 'Verified local backups',
    requires: [Storage],
    setup: ({ get, logger, clock }) => {
      const db = get(Storage);
      return {
        async create(label) {
          const backup = await createBackup(db, { dir: options.dir, clock, ...(label === undefined ? {} : { label }) });
          const removed = pruneBackups(options.dir, backup.manifest.source, options.retention, { clock });
          logger.info('Backup created', { id: backup.manifest.id, bytes: backup.manifest.bytes, pruned: removed.length });
          return backup;
        },
        list: () => listBackups(options.dir),
        verify: verifyBackup,
      };
    },
  });
}
