import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { ForgeError, compareVersions, randomId } from '@forge-foundation/core';
import { applyPlan, pendingTransaction } from './apply.ts';
import { getBlueprint, getCapability, resolveCapabilities, type Assets } from './assets.ts';
import { checkName, contentHash, envPrefixFor, readManifest, MANIFEST_PATH, type Manifest } from './manifest.ts';
import { makePlan, type Plan, type Resolution } from './plan.ts';

export interface Creation {
  root: string;
  plan: Plan;
}

export function planCreate(assets: Assets, options: { root: string; name?: string; blueprint: string; capabilities?: string[] }): Creation {
  const root = resolve(options.root);
  const name = checkName(options.name ?? basename(root));
  const blueprint = getBlueprint(assets, options.blueprint);
  if (existsSync(root) && readdirSync(root).some((entry) => entry !== '.git' && entry !== '.DS_Store')) {
    throw new ForgeError('DIRECTORY_NOT_EMPTY', `${root} is not empty.`, { category: 'conflict', hint: 'Choose another folder, or adopt an existing project with "forge init".' });
  }
  const capabilities = [...new Set([...blueprint.capabilities, ...(options.capabilities ?? [])])];
  capabilities.forEach((id) => getCapability(assets, id));
  const plan = makePlan({ root, assets, action: 'create', id: randomId('chg'), selection: { name, envPrefix: envPrefixFor(name), blueprint: blueprint.id, capabilities } });
  return { root, plan };
}

/**
 * Build the project beside its destination and move it into place, so a failure leaves nothing.
 * With `fresh`, a folder that appeared since the plan was made is refused instead of filled.
 */
export function create({ root, plan }: Creation, options: { fresh?: boolean } = {}): void {
  if (options.fresh && lstatSync(root, { throwIfNoEntry: false })) throw new ForgeError('PATH_TAKEN', `${root} exists already.`, { category: 'conflict' });
  if (existsSync(root)) return applyPlan(root, plan);
  mkdirSync(dirname(root), { recursive: true });
  const temp = join(dirname(root), `.${basename(root)}.${randomId('forge')}`);
  // Fails if anything is there already, such as a link that somebody left to catch the files.
  mkdirSync(temp);
  try {
    applyPlan(temp, plan);
    renameSync(temp, root);
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

/** The project's own source, for finding uses of something that is about to be removed. */
export function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', 'dist', 'vendor', 'data'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.[cm]?[jt]sx?$/.test(entry.name)) out.push(relative(root, path).split(sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

function openProject(root: string): Manifest {
  const pending = pendingTransaction(root);
  if (pending) {
    throw new ForgeError('TRANSACTION_PENDING', `An earlier "${pending.action}" was interrupted.`, { category: 'conflict', hint: 'Run "forge upgrade --recover" to put the files back.' });
  }
  return readManifest(root);
}

const selectionOf = (manifest: Manifest, capabilities = manifest.capabilities) => ({
  name: manifest.name, envPrefix: manifest.envPrefix, blueprint: manifest.blueprint?.id ?? null, capabilities,
});

function sameVersion(assets: Assets, manifest: Manifest): void {
  if (manifest.forgeVersion !== assets.version) {
    throw new ForgeError('VERSION_MISMATCH', `This project was written by FORGE ${manifest.forgeVersion}; this is ${assets.version}.`, { category: 'conflict', hint: 'Run "forge upgrade" first, so that each step stays small.' });
  }
}

/** Start using FORGE in an existing project. Adds files under src/ and leaves all others alone. */
export function planInit(assets: Assets, options: { root: string; capabilities: string[] }): Plan {
  const root = resolve(options.root);
  if (existsSync(join(root, MANIFEST_PATH))) throw new ForgeError('ALREADY_A_PROJECT', 'This project already uses FORGE.', { category: 'conflict', hint: 'Use "forge add" to add capabilities.' });
  let name: unknown;
  try {
    name = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: unknown }).name;
  } catch {
    throw new ForgeError('PACKAGE_JSON_MISSING', 'There is no readable package.json here.', { category: 'validation', hint: 'Use "forge create" to start a new project.' });
  }
  options.capabilities.forEach((id) => getCapability(assets, id));
  const slug = String(name ?? basename(root)).toLowerCase().replace(/^@[^/]*\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '') || 'app';
  return makePlan({ root, assets, action: 'init', id: randomId('chg'), selection: { name: checkName(slug.slice(0, 60)), envPrefix: envPrefixFor(slug), blueprint: null, capabilities: options.capabilities } });
}

export function planAdd(assets: Assets, root: string, ids: string[], resolutions?: Record<string, Resolution>): Plan {
  const current = openProject(root);
  sameVersion(assets, current);
  ids.forEach((id) => getCapability(assets, id));
  const present = new Set(resolveCapabilities(assets, current.capabilities).map((capability) => capability.id));
  if (ids.every((id) => present.has(id) && current.capabilities.includes(id))) {
    throw new ForgeError('CAPABILITY_PRESENT', `Already in this project: ${ids.join(', ')}.`, { category: 'conflict' });
  }
  const capabilities = [...new Set([...current.capabilities, ...ids])];
  return makePlan({ root, assets, current, action: `add ${ids.join(' ')}`, id: randomId('chg'), selection: selectionOf(current, capabilities), ...(resolutions ? { resolutions } : {}) });
}

export function planRemove(assets: Assets, root: string, ids: string[]): Plan {
  const current = openProject(root);
  sameVersion(assets, current);
  const present = resolveCapabilities(assets, current.capabilities);
  for (const id of ids) {
    getCapability(assets, id);
    if (!present.some((capability) => capability.id === id)) throw new ForgeError('CAPABILITY_ABSENT', `This project does not have "${id}".`, { category: 'not_found' });
    const users = present.filter((capability) => capability.requires.includes(id) && !ids.includes(capability.id));
    if (users.length > 0) {
      throw new ForgeError('CAPABILITY_IN_USE', `"${id}" is needed by ${users.map((user) => user.id).join(', ')}.`, { category: 'conflict', hint: 'Remove those as well, in the same command.' });
    }
  }
  // Requirements of what remains stay, even if they were only implied before.
  const capabilities = present.map((capability) => capability.id).filter((id) => !ids.includes(id));
  const plan = makePlan({ root, assets, current, action: `remove ${ids.join(' ')}`, id: randomId('chg'), selection: selectionOf(current, capabilities) }, sourceFiles(root));
  plan.notes.push('Stored data and configuration were not touched. Remove settings for the capability from config/ if there are any.');
  return plan;
}

export function planUpgrade(assets: Assets, root: string, resolutions?: Record<string, Resolution>): Plan {
  const current = openProject(root);
  if (compareVersions(assets.version, current.forgeVersion) < 0) {
    throw new ForgeError('DOWNGRADE', `This project uses FORGE ${current.forgeVersion}, which is newer than this CLI (${assets.version}).`, { category: 'conflict', hint: 'Upgrade the FORGE CLI.' });
  }
  const unknown = Object.keys(resolutions ?? {});
  const plan = makePlan({ root, assets, current, action: 'upgrade', id: randomId('chg'), selection: selectionOf(current), ...(resolutions ? { resolutions } : {}) }, sourceFiles(root));
  const known = new Set([...plan.changes.map((change) => change.path), ...Object.keys(current.files)]);
  const wrong = unknown.filter((path) => !known.has(path));
  if (wrong.length > 0) throw new ForgeError('RESOLUTION_UNKNOWN', `Not part of this upgrade: ${wrong.join(', ')}.`, { category: 'validation' });
  return plan;
}

export type FileState = 'unchanged' | 'changed' | 'missing';

/** How each generated file compares with what FORGE wrote. */
export function fileStates(root: string, manifest: Manifest): Array<{ path: string; owner: 'forge' | 'you'; state: FileState }> {
  return Object.entries(manifest.files).map(([path, { owner, sha256 }]) => {
    const full = join(root, path);
    return { path, owner, state: !existsSync(full) ? 'missing' : contentHash(path, readFileSync(full)) === sha256 ? 'unchanged' : 'changed' };
  });
}
