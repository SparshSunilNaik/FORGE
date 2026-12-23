import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createBackup, listBackups, pruneBackups, restoreBackup, verifyBackup, type Backup } from '@forge-foundation/backup';
import { ForgeError } from '@forge-foundation/core';
import { acquireInstanceLock } from '@forge-foundation/lifecycle';
import { describeApp } from '@forge-foundation/project';
import { basename } from 'node:path';
import { EXIT, text, type CommandSpec } from '../command.ts';

async function dataOf(root: string) {
  const facts = await describeApp(root);
  if (!facts.database || !facts.backups) {
    throw new ForgeError('CAPABILITY_ABSENT', 'This project has no backups.', { category: 'not_found', hint: 'Add them with "forge add backup".' });
  }
  return { ...facts, database: facts.database, backups: facts.backups };
}

const size = (bytes: number) => (bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);
const row = ({ path, manifest }: Backup) => [manifest.createdAt, size(manifest.bytes), manifest.label ?? '', basename(path)];
const plain = ({ path, manifest }: Backup) => ({ path, ...manifest });

export const backup: CommandSpec = {
  name: 'backup',
  arity: [0, 0],
  summary: 'Back up the database of this application',
  details: 'Works while the application runs. Each backup is checked before it counts. Backups are not encrypted and are on the same disk, so copy important ones elsewhere.',
  options: {
    label: { value: 'text', description: 'Note to store with the backup.' },
    to: { value: 'folder', description: 'Write to another folder. Old backups there are not pruned.' },
    list: { description: 'List the backups instead.' },
    verify: { value: 'file', description: 'Check an existing backup instead.' },
  },
  examples: ['forge backup --label "before upgrade"', 'forge backup --list'],
  async run({ flags, terminal, cwd, project }) {
    const file = text(flags['verify']);
    if (file) {
      const found = await verifyBackup(resolve(cwd, file));
      terminal.print(`${terminal.good('Usable:')} ${found.path}`);
      return { data: plain(found) };
    }
    const { database, backups } = await dataOf(project());
    const to = text(flags['to']);
    const dir = to ? resolve(cwd, to) : backups.dir;
    if (flags['list']) {
      const all = listBackups(dir);
      if (all.length === 0) terminal.print('There are no backups yet.');
      terminal.table(all.map(row), '');
      return { data: all.map(plain) };
    }
    if (!existsSync(database)) throw new ForgeError('DATABASE_MISSING', `There is no database at ${database} yet.`, { category: 'not_found', hint: 'It appears when the application first starts.' });
    const label = text(flags['label']);
    const made = await createBackup(database, { dir, ...(label ? { label } : {}) });
    const pruned = to ? [] : pruneBackups(dir, basename(database), { keep: backups.keep, maxAgeDays: backups.maxAgeDays });
    terminal.print(`${terminal.good('Backed up')} ${size(made.manifest.bytes)} to ${made.path}`);
    if (pruned.length > 0) terminal.print(`Deleted ${pruned.length} old backups.`);
    return { data: { ...plain(made), pruned: pruned.map((item) => item.path) } };
  },
};

export const restore: CommandSpec = {
  name: 'restore',
  args: '<backup|latest>',
  arity: [1, 1],
  summary: 'Restore a backup',
  details: 'Checks the backup first. An existing database is replaced only with --replace, and is kept beside the new one. The application must be stopped.',
  options: {
    to: { value: 'file', description: 'Restore to this file instead of the application’s database.' },
    replace: { description: 'Allow replacing a database that exists.' },
    yes: { short: 'y', description: 'Do not ask before replacing.' },
  },
  examples: ['forge restore latest --to /tmp/check.db', 'forge restore latest --replace'],
  async run({ args, flags, terminal, cwd, project }) {
    const facts = await dataOf(project());
    const wanted = args[0] === 'latest' ? listBackups(facts.backups.dir)[0]?.path : resolve(cwd, args[0]!);
    if (!wanted) throw new ForgeError('BACKUP_NOT_FOUND', 'There are no backups.', { category: 'not_found' });
    const to = text(flags['to']);
    const destination = to ? resolve(cwd, to) : facts.database;
    if (flags['replace'] && existsSync(destination) && !flags['yes']) {
      if (!terminal.interactive) throw new ForgeError('CONFIRMATION_NEEDED', 'Confirm the replacement with --yes.', { category: 'validation' });
      if (!(await terminal.confirm(`Replace ${destination} with the backup ${basename(wanted)}?`))) return { exitCode: EXIT.cancelled };
    }
    // Hold the application's own lock, so that it cannot start in the middle.
    const lock = destination === facts.database ? acquireInstanceLock(facts.lock) : undefined;
    try {
      const result = await restoreBackup({ backup: wanted, destination, replace: flags['replace'] === true, ...(facts.schema ? { supported: facts.schema } : {}) });
      terminal.print(`${terminal.good('Restored')} the backup of ${result.backup.manifest.createdAt} to ${destination}`);
      if (result.previous) terminal.print(`The previous database is at ${result.previous}`);
      return { data: { destination, backup: plain(result.backup), previous: result.previous ?? null } };
    } finally {
      lock?.release();
    }
  },
};
