import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NODE_RANGE, listFiles, render, resolveCapabilities, resolvePackages, type Assets } from '@forge-foundation/project';

export interface Setting { path: string; allowed: string; default: unknown; description?: string }
/** The capability, blueprint or package that brings a file. */
export interface Origin { kind: 'capability' | 'blueprint' | 'package' | 'forge'; id: string }
export interface PlannedFile {
  path: string;
  /** `forge` files are maintained by upgrades. `you` files are yours once written. */
  owner: 'forge' | 'you';
  bytes: number;
  from: Origin;
}

/** Says for each file of a project what brought it. */
export function originOf(assets: Assets, blueprint: string | null, path: string): Origin {
  const item = blueprint === null ? undefined : assets.blueprints.get(blueprint);
  if (path.startsWith('vendor/')) {
    const found = Object.entries(assets.catalog.packages).find(([, entry]) => path.endsWith(`/${entry.file}`));
    return found ? { kind: 'package', id: found[0] } : { kind: 'forge', id: 'forge' };
  }
  if (item && existsSync(join(item.dir, path))) return { kind: 'blueprint', id: item.id };
  const owner = [...assets.capabilities.values()].find((capability) => capability.files.some((file) => file.to === path));
  return owner ? { kind: 'capability', id: owner.id } : { kind: 'forge', id: 'forge' };
}

/** What this version of FORGE contains. All of it comes from the assets that the CLI uses to write projects. */
export function describeCatalog(assets: Assets) {
  const settings = JSON.parse(readFileSync(join(assets.dir, 'settings.json'), 'utf8')) as { capabilities: Record<string, Setting[]>; blueprints: Record<string, Setting[]> };
  const capabilities = [...assets.capabilities.values()];
  return {
    version: assets.version,
    node: NODE_RANGE,
    blueprints: [...assets.blueprints.values()].map((item) => {
      const { files, resolved, packageJson } = render(assets, { name: 'my-app', envPrefix: 'MY_APP_', blueprint: item.id, capabilities: item.capabilities });
      return {
        id: item.id, title: item.title, description: item.description, guide: item.guide, version: item.version, chosen: item.capabilities, capabilities: resolved.map((capability) => capability.id),
        files: [...files].map(([path, { owner, content }]): PlannedFile => ({ path, owner, bytes: content.length, from: originOf(assets, item.id, path) })).sort((a, b) => (a.path < b.path ? -1 : 1)),
        ownFiles: listFiles(item.dir).length, scripts: packageJson.scripts, settings: settings.blueprints[item.id] ?? [],
      };
    }),
    capabilities: capabilities.map((item) => ({
      id: item.id, title: item.title, description: item.description, guide: item.guide, requires: item.requires, migrations: item.migrations,
      brings: item.packages, packages: resolvePackages(assets, item.packages), files: item.files.map(({ to, owner }) => ({ path: to, owner })), settings: settings.capabilities[item.id] ?? [],
      blueprints: [...assets.blueprints.values()].filter((blueprint) => item.id === 'foundation' || resolveCapabilities(assets, blueprint.capabilities).some((other) => other.id === item.id)).map((blueprint) => blueprint.id),
    })),
    packages: Object.entries(assets.catalog.packages).map(([id, entry]) => ({ id, name: entry.name, version: entry.version, requires: entry.requires, external: Object.keys(entry.dependencies) })),
  };
}
