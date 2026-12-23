import { closeSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { ForgeError, sha256 } from '@forge-foundation/core';
import { BASE_DIR, MANIFEST_PATH } from './manifest.ts';
import { conflicts, writes, type Plan } from './plan.ts';

const TRANSACTION = '.forge/transaction';
const HISTORY = '.forge/history';
const KEEP_HISTORY = 5;

interface Journal {
  id: string;
  action: string;
  /** Order in which files are put in place. `before` and `after` are hashes, null for absent. */
  steps: Array<{ path: string; before: string | null; after: string | null }>;
}

const hashOf = (path: string): string | null => (existsSync(path) ? sha256(readFileSync(path)) : null);

function writeDurably(path: string, content: Buffer | string): void {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'w', 0o644);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A symlinked folder in the project must not redirect writes elsewhere. */
function assertInside(root: string, path: string): void {
  let dir = dirname(join(root, path));
  while (!existsSync(dir)) dir = dirname(dir);
  const [real, base] = [realpathSync(dir), realpathSync(root)];
  if (real !== base && !real.startsWith(base + sep)) throw new ForgeError('PATH_OUTSIDE_PROJECT', `${path} leads outside the project.`, { category: 'forbidden' });
  const target = join(root, path);
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) throw new ForgeError('PATH_IS_LINK', `${path} is a symbolic link, so FORGE will not replace it.`, { category: 'conflict' });
}

export interface ApplyOptions {
  /** Test hook, called before each file is put in place. */
  onStep?: (index: number, path: string) => void;
}

/**
 * Carry out a plan so that the project ends up entirely new or entirely as it was.
 *
 * New files are staged and originals copied first. A journal is then written, and only after
 * that does any project file change. If the process dies part way, `recover` undoes it.
 */
export function applyPlan(root: string, plan: Plan, options: ApplyOptions = {}): void {
  const open = conflicts(plan);
  if (open.length > 0) {
    throw new ForgeError('PLAN_HAS_CONFLICTS', `${open.length} files need a decision first.`, { category: 'conflict', details: { files: open.map((change) => change.path) } });
  }
  if (pendingTransaction(root)) throw new ForgeError('TRANSACTION_PENDING', 'An earlier change was interrupted.', { category: 'conflict', hint: 'Run "forge upgrade --recover" first.' });
  const work = join(root, TRANSACTION);
  rmSync(work, { recursive: true, force: true });
  const id = plan.manifest.history.at(-1)!.id;

  const targets = new Map<string, Buffer | null>();
  for (const change of writes(plan)) targets.set(change.path, change.kind === 'delete' ? null : change.content!);
  for (const [path, content] of plan.base) targets.set(`${BASE_DIR}/${path}`, content);
  // Last, so that a manifest never describes files that are not there yet.
  targets.set(MANIFEST_PATH, Buffer.from(`${JSON.stringify(plan.manifest, null, 2)}\n`));

  const journal: Journal = { id, action: plan.action, steps: [] };
  for (const [path, content] of targets) {
    assertInside(root, path);
    const before = hashOf(join(root, path));
    const after = content === null ? null : sha256(content);
    if (before === after) continue;
    if (before !== null) {
      mkdirSync(dirname(join(work, 'before', path)), { recursive: true });
      cpSync(join(root, path), join(work, 'before', path));
    }
    if (content !== null) writeDurably(join(work, 'after', path), content);
    journal.steps.push({ path, before, after });
  }
  writeDurably(join(work, 'journal.tmp'), JSON.stringify(journal, null, 2));
  renameSync(join(work, 'journal.tmp'), join(work, 'journal.json'));

  try {
    journal.steps.forEach((step, i) => {
      options.onStep?.(i, step.path);
      const target = join(root, step.path);
      if (step.after === null) rmSync(target, { force: true });
      else {
        mkdirSync(dirname(target), { recursive: true });
        renameSync(join(work, 'after', step.path), target);
      }
    });
  } catch (error) {
    undo(root, work, journal);
    rmSync(work, { recursive: true, force: true });
    throw new ForgeError('APPLY_FAILED', 'The change could not be completed, so everything was put back.', { cause: error });
  }

  mkdirSync(join(root, HISTORY), { recursive: true });
  rmSync(join(work, 'after'), { recursive: true, force: true });
  renameSync(work, join(root, HISTORY, id));
  const old = readdirSync(join(root, HISTORY)).sort().slice(0, -KEEP_HISTORY);
  for (const name of old) rmSync(join(root, HISTORY, name), { recursive: true, force: true });
}

function undo(root: string, work: string, journal: Journal): void {
  for (const step of [...journal.steps].reverse()) {
    const target = join(root, step.path);
    if (hashOf(target) === step.before) continue;
    if (step.before === null) rmSync(target, { force: true });
    else {
      mkdirSync(dirname(target), { recursive: true });
      const temp = `${target}.forge-restore`;
      cpSync(join(work, 'before', step.path), temp);
      renameSync(temp, target);
    }
  }
}

function readJournal(dir: string): Journal | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'journal.json'), 'utf8')) as Journal;
  } catch {
    return undefined;
  }
}

/** An interrupted change, if there is one. Staging without a journal has changed nothing. */
export function pendingTransaction(root: string): { id: string; action: string } | undefined {
  const journal = readJournal(join(root, TRANSACTION));
  return journal && { id: journal.id, action: journal.action };
}

/** Undo an interrupted change. Files edited since then are reported and left for you. */
export function recover(root: string): { restored: boolean; action?: string } {
  const work = join(root, TRANSACTION);
  const journal = readJournal(work);
  if (!journal) {
    rmSync(work, { recursive: true, force: true });
    return { restored: false };
  }
  assertUnedited(root, journal);
  undo(root, work, journal);
  rmSync(work, { recursive: true, force: true });
  return { restored: true, action: journal.action };
}

function assertUnedited(root: string, journal: Journal): void {
  const edited = journal.steps.filter((step) => ![step.before, step.after].includes(hashOf(join(root, step.path)))).map((step) => step.path);
  if (edited.length > 0) {
    throw new ForgeError('ROLLBACK_WOULD_LOSE_EDITS', `${edited.length} files were edited after that change.`, {
      category: 'conflict', details: { files: edited }, hint: `Originals are in ${HISTORY} or ${TRANSACTION}. Copy what you need by hand.`,
    });
  }
}

/** Undo the latest completed change, as long as nothing it wrote has been edited since. */
export function rollback(root: string): { id: string; action: string } {
  const dir = join(root, HISTORY);
  const latest = existsSync(dir) ? readdirSync(dir).sort().at(-1) : undefined;
  const journal = latest && readJournal(join(dir, latest));
  if (!latest || !journal) throw new ForgeError('NOTHING_TO_ROLL_BACK', 'There is no earlier change to undo.', { category: 'not_found' });
  if (!journal.steps.some((step) => step.path === MANIFEST_PATH && step.before !== null)) {
    throw new ForgeError('NOTHING_TO_ROLL_BACK', 'The latest change created this project.', { category: 'not_found', hint: 'Delete the folder yourself if you no longer want it.' });
  }
  assertUnedited(root, journal);
  undo(root, join(dir, latest), journal);
  rmSync(join(dir, latest), { recursive: true, force: true });
  return { id: journal.id, action: journal.action };
}
