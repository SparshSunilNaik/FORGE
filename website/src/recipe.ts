// What `forge create` would make of a choice. Shared by the build, the page and its test.
import { blueprints, capabilities, packages, release, type Blueprint, type Capability } from './data.ts';

export const capability = (id: string): Capability => capabilities.find((item) => item.id === id)!;
export const blueprint = (id: string): Blueprint => blueprints.find((item) => item.id === id)!;
export const title = (id: string) => capability(id).title;

/** These capabilities, and all that they need, in the order of the registry. */
export function withNeeds(ids: readonly string[]): string[] {
  const found = new Set<string>();
  const visit = (id: string) => {
    if (found.has(id) || id === 'foundation') return;
    found.add(id);
    capability(id).requires.forEach(visit);
  };
  ids.forEach(visit);
  return capabilities.map((item) => item.id).filter((id) => found.has(id));
}

export const goodName = (name: string) => /^[a-z][a-z0-9-]{0,62}$/.test(name) && !name.endsWith('-');

export interface Recipe { blueprint: Blueprint; capabilities: string[]; extra: string[]; files: Array<{ path: string; owner: 'forge' | 'you' }>; command: string }

export function recipe(id: string, chosen: readonly string[], name: string): Recipe {
  const base = blueprint(id);
  const all = withNeeds([...base.capabilities, ...chosen]);
  // Only what has to be written: a need comes by itself.
  const extra = chosen.filter((item) => !base.capabilities.includes(item) && !chosen.some((other) => other !== item && withNeeds([other]).includes(item)));
  const files = new Map(base.files.map(({ path, owner }) => [path, { path, owner }]));
  files.set('package.json', { path: 'package.json', owner: 'you' });
  const vendored = new Set<string>();
  const visit = (pack: string) => {
    if (vendored.has(pack)) return;
    vendored.add(pack);
    packages.find((item) => item.id === pack)!.requires.forEach(visit);
  };
  for (const item of all.filter((part) => !base.capabilities.includes(part))) {
    for (const { path, owner } of capability(item).files) if (!files.has(path)) files.set(path, { path, owner });
    capability(item).packages.forEach(visit);
  }
  for (const pack of vendored) {
    const path = `vendor/forge/forge-foundation-${pack}-${release.version}.tgz`;
    files.set(path, { path, owner: 'forge' });
  }
  return {
    blueprint: base, capabilities: all, extra, files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
    command: ['forge create', name, '--blueprint', id, ...extra.flatMap((item) => ['--with', item])].join(' '),
  };
}
