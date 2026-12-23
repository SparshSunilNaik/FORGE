import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ForgeError } from '@forge-foundation/core';
import { diff3Merge } from 'node-diff3';
import { type Assets } from './assets.ts';
import { BASE_DIR, MANIFEST_PATH, contentHash, isBinary, type Manifest } from './manifest.ts';
import { NODE_RANGE, render, type Selection } from './render.ts';

export type ChangeKind =
  /** Written for the first time. */
  | 'create'
  /** Unmodified by you, replaced with the new version. */
  | 'update'
  /** Modified by you and changed by FORGE in different places: both are kept. */
  | 'merge'
  /** Generated, unmodified, and no longer needed. */
  | 'delete'
  /** Left exactly as it is, for the stated reason. */
  | 'keep'
  /** Needs a decision. Nothing is written while any of these remain. */
  | 'conflict';

export interface Change {
  path: string;
  kind: ChangeKind;
  reason: string;
  /** New content for create, update and merge. */
  content?: Buffer;
  /** For conflicts: the merged text with markers, to help decide. */
  preview?: string;
}

export type Resolution = 'mine' | 'theirs';

export interface Plan {
  action: string;
  from: string | null;
  to: string;
  changes: Change[];
  /** Things to know or do by hand. */
  notes: string[];
  manifest: Manifest;
  /** New pristine copies, used as the common ancestor of the next merge. */
  base: Map<string, Buffer | null>;
  /** Whether dependencies changed, so that an install is needed. */
  needsInstall: boolean;
}

export interface PlanInput {
  root: string;
  assets: Assets;
  /** Absent when creating or adopting. */
  current?: Manifest;
  selection: Selection;
  action: string;
  /** How to settle files that conflict. */
  resolutions?: Record<string, Resolution>;
  now?: Date;
  id: string;
}

const read = (path: string): Buffer | undefined => (existsSync(path) ? readFileSync(path) : undefined);
const lf = (buffer: Buffer) => buffer.toString('utf8').replace(/\r\n/g, '\n');
const usesCrlf = (buffer: Buffer) => buffer.includes('\r\n');

function threeWay(mine: Buffer, base: Buffer, theirs: Buffer): { clean: boolean; text: string } {
  const regions = diff3Merge(lf(mine).split('\n'), lf(base).split('\n'), lf(theirs).split('\n'), { excludeFalseConflicts: true });
  let clean = true;
  const lines = regions.flatMap((region) => {
    if (region.ok) return region.ok;
    clean = false;
    return ['<<<<<<< yours', ...region.conflict!.a, '=======', ...region.conflict!.b, '>>>>>>> FORGE'];
  });
  const text = lines.join('\n');
  return { clean, text: usesCrlf(mine) ? text.replace(/\n/g, '\r\n') : text };
}

type Section = 'dependencies' | 'devDependencies' | 'scripts';
const SECTIONS: Section[] = ['dependencies', 'devDependencies', 'scripts'];

/** package.json is shared: FORGE maintains the entries it wrote, and nothing else in it. */
function planPackageJson(input: PlanInput, wanted: Manifest['packageJson'], changes: Change[], notes: string[]): { recorded: Manifest['packageJson']; needsInstall: boolean } {
  const path = join(input.root, 'package.json');
  const raw = read(path);
  let document: Record<string, unknown>;
  try {
    document = raw ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : { name: input.selection.name, version: '0.1.0', private: true, type: 'module', engines: { node: NODE_RANGE } };
  } catch {
    throw new ForgeError('PACKAGE_JSON_INVALID', 'package.json is not valid JSON.', { category: 'validation' });
  }
  if (raw && document['type'] !== 'module') {
    throw new ForgeError('PACKAGE_NOT_ESM', 'package.json must have "type": "module".', { category: 'validation', hint: 'FORGE packages are ES modules.' });
  }
  const before = JSON.stringify(document);
  const recorded: Manifest['packageJson'] = { dependencies: {}, devDependencies: {}, scripts: {} };
  const problems: string[] = [];
  let needsInstall = raw === undefined;
  for (const section of SECTIONS) {
    const actual = { ...((document[section] as Record<string, string> | undefined) ?? {}) };
    const old = input.current?.packageJson[section] ?? {};
    const next = wanted[section];
    for (const [key, value] of Object.entries(next)) {
      const mine = actual[key];
      const wrote = old[key];
      const resolution = input.resolutions?.['package.json'];
      if (mine === value || mine === undefined || mine === wrote || resolution === 'theirs') {
        // A script or dependency you removed on purpose stays removed, unless FORGE's own code needs it.
        if (mine === undefined && wrote !== undefined && wrote === value && !key.startsWith('@forge-foundation/')) {
          recorded[section][key] = value;
          continue;
        }
        if (mine !== value && section !== 'scripts') needsInstall = true;
        actual[key] = value;
      } else if (wrote === undefined && key.startsWith('@forge-foundation/') && resolution !== 'mine') {
        problems.push(`${section}.${key} is "${mine}" but FORGE needs "${value}"`);
      } else if (wrote !== value && key.startsWith('@forge-foundation/') && resolution !== 'mine') {
        problems.push(`${section}.${key} was changed to "${mine}"; FORGE wants "${value}"`);
      } else if (wrote !== value) {
        notes.push(`package.json: kept your ${section}.${key} "${mine}". FORGE ${input.assets.version} suggests "${value}".`);
      }
      recorded[section][key] = value;
    }
    for (const [key, wrote] of Object.entries(old)) {
      if (Object.hasOwn(next, key) || actual[key] === undefined) continue;
      if (actual[key] === wrote) {
        delete actual[key];
        if (section !== 'scripts') needsInstall = true;
      } else notes.push(`package.json: kept your ${section}.${key}, which FORGE no longer uses.`);
    }
    const sorted = section === 'scripts' ? actual : Object.fromEntries(Object.entries(actual).sort(([a], [b]) => (a < b ? -1 : 1)));
    if (Object.keys(sorted).length > 0) document[section] = sorted;
    else delete document[section];
  }
  if (problems.length > 0) changes.push({ path: 'package.json', kind: 'conflict', reason: problems.join('; ') });
  else if (!raw || JSON.stringify(document) !== before) {
    const indent = raw ? (/^\{\r?\n([ \t]+)/.exec(raw.toString('utf8'))?.[1] ?? 2) : 2;
    let text = `${JSON.stringify(document, null, indent)}\n`;
    if (raw && usesCrlf(raw)) text = text.replace(/\n/g, '\r\n');
    changes.push({ path: 'package.json', kind: raw ? 'update' : 'create', reason: raw ? 'only the entries FORGE maintains' : 'new', content: Buffer.from(text) });
  }
  return { recorded, needsInstall };
}

/** Which of your files import something that is about to disappear. */
function importsOf(root: string, paths: Iterable<string>, gone: (specifier: string, from: string) => boolean): string[] {
  const users: string[] = [];
  for (const path of paths) {
    const content = read(join(root, path));
    if (!content) continue;
    const specifiers = [...content.toString('utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1]!);
    if (specifiers.some((specifier) => gone(specifier, path))) users.push(path);
  }
  return users;
}

/**
 * Compare what FORGE would write with what is there and what it wrote last time.
 * This only reads. The same engine serves create, add, remove, init and upgrade.
 */
export function makePlan(input: PlanInput, sourceFiles: readonly string[] = []): Plan {
  const { root, assets, current, selection } = input;
  const rendered = render(assets, selection);
  const changes: Change[] = [];
  const notes: string[] = [];
  const files: Manifest['files'] = {};
  const base = new Map<string, Buffer | null>();
  const readBase = (path: string) => read(join(root, BASE_DIR, path));

  for (const [path, { owner, content: wanted }] of rendered.files) {
    const disk = read(join(root, path));
    const record = current?.files[path];
    const wantedHash = contentHash(path, wanted);
    const diskHash = disk && contentHash(path, disk);
    const resolution = input.resolutions?.[path];
    const accept = () => {
      files[path] = { owner, sha256: wantedHash };
      if (owner === 'forge' && !isBinary(path)) base.set(path, wanted);
    };

    if (owner === 'you') {
      if (record) {
        files[path] = record;
        // Remember what was generated, so that an untouched file can still be recognised later.
        if (record.sha256 !== wantedHash && current?.forgeVersion !== assets.version) notes.push(`${path}: FORGE ${assets.version} has a newer example of this file. Yours was not touched.`);
      } else if (disk) {
        changes.push({ path, kind: 'keep', reason: 'you already have this file' });
        files[path] = { owner, sha256: wantedHash };
      } else {
        changes.push({ path, kind: 'create', reason: 'yours from now on', content: wanted });
        files[path] = { owner, sha256: wantedHash };
      }
      continue;
    }
    if (diskHash === wantedHash) {
      accept();
      continue;
    }
    if (!disk) {
      if (record && record.sha256 === wantedHash && !path.startsWith('vendor/')) {
        changes.push({ path, kind: resolution === 'mine' ? 'keep' : 'create', reason: resolution === 'mine' ? 'you deleted it' : 'was missing; FORGE needs it' });
        if (resolution !== 'mine') changes.at(-1)!.content = wanted;
      } else changes.push({ path, kind: 'create', reason: 'new', content: wanted });
      accept();
      continue;
    }
    if (record && diskHash === record.sha256) {
      changes.push({ path, kind: 'update', reason: 'you have not changed it', content: wanted });
      accept();
      continue;
    }
    if (resolution === 'theirs') {
      changes.push({ path, kind: 'update', reason: 'you chose the new version', content: wanted });
      accept();
      continue;
    }
    if (record && record.sha256 === wantedHash) {
      changes.push({ path, kind: 'keep', reason: 'you changed it, and FORGE has nothing new' });
      accept();
      continue;
    }
    if (resolution === 'mine') {
      changes.push({ path, kind: 'keep', reason: 'you chose your version' });
      accept();
      continue;
    }
    const ancestor = readBase(path);
    if (record && ancestor && !isBinary(path)) {
      const { clean, text } = threeWay(disk, ancestor, wanted);
      if (clean) changes.push({ path, kind: 'merge', reason: 'your changes and the new version do not overlap', content: Buffer.from(text) });
      else changes.push({ path, kind: 'conflict', reason: 'you and FORGE changed the same lines', preview: text });
      accept();
      continue;
    }
    changes.push({ path, kind: 'conflict', reason: record ? 'you changed it and it cannot be merged' : 'a file with this name already exists' });
    accept();
  }

  if (current) {
    const leaving = Object.entries(current.files).filter(([path]) => !rendered.files.has(path));
    // Files of yours that stay, and might still use what is leaving.
    const removable = leaving.filter(([path, record]) => {
      const disk = read(join(root, path));
      return disk && contentHash(path, disk) === record.sha256;
    });
    const goneFiles = new Set(leaving.map(([path]) => path));
    const goneModules = new Set([...goneFiles].filter((path) => path.startsWith('src/')));
    const gonePackages = new Set(Object.keys(current.packageJson.dependencies).filter((name) => name.startsWith('@forge-foundation/') && !Object.hasOwn(rendered.packageJson.dependencies, name)));
    const isGone = (specifier: string, from: string) => {
      if (gonePackages.has(specifier)) return true;
      if (!specifier.startsWith('.')) return false;
      return goneModules.has(new URL(specifier, `file:///${from}`).pathname.slice(1));
    };
    const staying = sourceFiles.filter((path) => !removable.some(([gone]) => gone === path) && !path.startsWith('src/forge/'));
    for (const path of importsOf(root, staying, isGone)) {
      changes.push({ path, kind: 'conflict', reason: 'it still imports something that would be removed; change it first' });
    }
    for (const [path, record] of leaving) {
      base.set(path, null);
      const disk = read(join(root, path));
      if (!disk) continue;
      if (contentHash(path, disk) === record.sha256) changes.push({ path, kind: 'delete', reason: 'generated, unchanged and no longer needed' });
      else if (!changes.some((change) => change.path === path)) changes.push({ path, kind: 'keep', reason: 'no longer needed, but you changed it' });
    }
  }

  const { recorded, needsInstall } = planPackageJson(input, rendered.packageJson, changes, notes);
  if (current && selection.blueprint !== null) {
    const blueprint = assets.blueprints.get(selection.blueprint)!;
    for (const [version, items] of Object.entries(blueprint.upgradeNotes)) {
      if (newer(version, current.forgeVersion) && !newer(version, assets.version)) notes.push(...items.map((item) => `${version}: ${item}`));
    }
  }
  const manifest: Manifest = {
    formatVersion: 1,
    name: selection.name,
    envPrefix: selection.envPrefix,
    forgeVersion: assets.version,
    blueprint: selection.blueprint === null ? null : { id: selection.blueprint, version: assets.blueprints.get(selection.blueprint)!.version },
    capabilities: [...selection.capabilities].sort(),
    requires: { node: NODE_RANGE },
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))),
    packageJson: recorded,
    history: [...(current?.history ?? []), { id: input.id, at: (input.now ?? new Date()).toISOString(), action: input.action, from: current?.forgeVersion ?? null, to: assets.version }].slice(-50),
  };
  changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { action: input.action, from: current?.forgeVersion ?? null, to: assets.version, changes, notes, manifest, base, needsInstall };
}

function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((version) => version.split('-')[0]!.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x![i] !== y![i]) return x![i]! > y![i]!;
  return false;
}

export const conflicts = (plan: Plan): Change[] => plan.changes.filter((change) => change.kind === 'conflict');
export const writes = (plan: Plan): Change[] => plan.changes.filter((change) => ['create', 'update', 'merge', 'delete'].includes(change.kind));
export { MANIFEST_PATH };
