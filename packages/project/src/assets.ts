import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ForgeError, parseWith } from '@forge-foundation/core';
import { z } from 'zod';

/** `forge` files are kept up to date by upgrades. `you` files are written once and then left alone. */
export const Owner = z.enum(['forge', 'you']);
export type Owner = z.infer<typeof Owner>;

const Id = z.string().regex(/^[a-z][a-z0-9-]*$/);
/** Forward slashes only, no empty, `.` or `..` parts, and no drive letters or streams of Windows. */
export const RelativePath = z.string().refine((path) => !/[\\:\0]/.test(path) && path.split('/').every((part) => !['', '.', '..'].includes(part)), 'must stay inside the project');

const Text = z.string().min(1);
const Capability = z.strictObject({
  id: Id,
  title: z.string(),
  description: z.string(),
  /** For a person who chooses. It has to be true of the code, like everything else here. */
  guide: z.strictObject({ plain: Text, usefulFor: z.array(Text).min(1), skipWhen: Text, technical: Text }),
  /** Name of the module in `src/forge` that exports `create`. Absent when there is nothing to start. */
  module: z.string().optional(),
  migrations: z.boolean().default(false),
  packages: z.array(z.string()),
  requires: z.array(Id),
  files: z.array(z.strictObject({ from: z.string(), to: RelativePath, owner: Owner })),
});
export type CapabilityAsset = z.infer<typeof Capability> & { dir: string; hasSettings: boolean };

const Blueprint = z.strictObject({
  id: Id,
  title: z.string(),
  description: z.string(),
  guide: z.strictObject({ plain: Text, forWhom: Text, usefulFor: z.array(Text).min(1), needs: z.array(Text).min(1), notIncluded: z.array(Text).min(1) }),
  version: z.string(),
  capabilities: z.array(Id),
  scripts: z.record(z.string(), z.string()).default({}),
  /** Extra npm dependencies of the blueprint's own code. */
  dependencies: z.record(z.string(), z.string()).default({}),
  /** What a person should do by hand when upgrading to a version. */
  upgradeNotes: z.record(z.string(), z.array(z.string())).default({}),
});
export type BlueprintAsset = z.infer<typeof Blueprint> & { dir: string };

const Catalog = z.strictObject({
  version: z.string(),
  packages: z.record(z.string(), z.strictObject({ name: z.string(), version: z.string(), file: z.string(), sha256: z.string(), requires: z.array(z.string()), dependencies: z.record(z.string(), z.string()) })),
  toolchain: z.record(z.string(), z.string()),
});
export type CatalogAsset = z.infer<typeof Catalog>;

/** Everything one FORGE release can put into a project. */
export interface Assets {
  dir: string;
  version: string;
  catalog: CatalogAsset;
  capabilities: Map<string, CapabilityAsset>;
  blueprints: Map<string, BlueprintAsset>;
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const folders = (dir: string) => readdirSync(dir).filter((name) => statSync(join(dir, name)).isDirectory()).sort();

export function loadAssets(dir: string): Assets {
  if (!existsSync(join(dir, 'catalog.json'))) {
    throw new ForgeError('ASSETS_MISSING', `This FORGE installation has no assets at ${dir}.`, { hint: 'In the FORGE repository, run "npm run build" first.' });
  }
  const catalog = parseWith(Catalog, readJson(join(dir, 'catalog.json')), 'The FORGE catalog');
  const capabilities = new Map<string, CapabilityAsset>();
  for (const name of folders(join(dir, 'capabilities'))) {
    const home = join(dir, 'capabilities', name);
    const data = parseWith(Capability, readJson(join(home, 'capability.json')), `Capability "${name}"`);
    const source = data.module === undefined ? '' : readFileSync(join(home, `${data.module}.ts`), 'utf8');
    capabilities.set(data.id, { ...data, dir: home, hasSettings: /^export const settings\b/m.test(source) });
  }
  const blueprints = new Map<string, BlueprintAsset>();
  for (const name of folders(join(dir, 'blueprints'))) {
    const home = join(dir, 'blueprints', name);
    const data = parseWith(Blueprint, readJson(join(home, 'blueprint.json')), `Blueprint "${name}"`);
    blueprints.set(data.id, { ...data, dir: join(home, 'files') });
  }
  return { dir, version: catalog.version, catalog, capabilities, blueprints };
}

export function getCapability(assets: Assets, id: string): CapabilityAsset {
  const capability = assets.capabilities.get(id);
  if (!capability || id === 'foundation') {
    const known = [...assets.capabilities.keys()].filter((name) => name !== 'foundation').join(', ');
    throw new ForgeError('CAPABILITY_UNKNOWN', `There is no capability "${id}".`, { category: 'not_found', hint: `Available: ${known}.` });
  }
  return capability;
}

export function getBlueprint(assets: Assets, id: string): BlueprintAsset {
  const blueprint = assets.blueprints.get(id);
  if (!blueprint) throw new ForgeError('BLUEPRINT_UNKNOWN', `There is no blueprint "${id}".`, { category: 'not_found', hint: `Available: ${[...assets.blueprints.keys()].join(', ')}.` });
  return blueprint;
}

/** The chosen capabilities and everything they need, dependencies first. */
export function resolveCapabilities(assets: Assets, ids: readonly string[]): CapabilityAsset[] {
  const out = new Map<string, CapabilityAsset>();
  const visit = (id: string) => {
    if (out.has(id)) return;
    const capability = getCapability(assets, id);
    capability.requires.forEach(visit);
    out.set(id, capability);
  };
  [...ids].sort().forEach(visit);
  return [...out.values()];
}

/** FORGE packages for a set of direct ones, with everything those depend on. */
export function resolvePackages(assets: Assets, names: Iterable<string>): string[] {
  const out = new Set<string>();
  const visit = (name: string) => {
    if (out.has(name)) return;
    const entry = assets.catalog.packages[name];
    if (!entry) throw new ForgeError('ASSETS_INVALID', `The catalog has no package "${name}".`);
    out.add(name);
    entry.requires.forEach(visit);
  };
  for (const name of names) visit(name);
  return [...out].sort();
}

export function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}
