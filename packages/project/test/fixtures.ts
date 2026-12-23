import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { TestContext } from 'node:test';
import { loadAssets, create, planCreate, type Assets, type Plan } from '@forge-foundation/project';
import { tempDir } from '@forge-foundation/testing';

const repo = join(import.meta.dirname, '../../..');

/** The real capabilities and blueprints, with small stand-ins for the package tarballs. */
export function makeAssets(t: TestContext, version = '1.0.0', change: (dir: string) => void = () => {}): Assets {
  const dir = tempDir(t);
  for (const kind of ['capabilities', 'blueprints']) cpSync(join(repo, kind), join(dir, kind), { recursive: true });
  mkdirSync(join(dir, 'packages'));
  for (const file of ['LICENSE', 'NOTICE']) cpSync(join(repo, file), join(dir, file));
  const packages: Record<string, unknown> = {};
  for (const name of readdirSync(join(repo, 'packages')).filter((item) => item !== 'project' && existsSync(join(repo, 'packages', item, 'package.json')))) {
    const pkg = JSON.parse(readFileSync(join(repo, 'packages', name, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    const file = `forge-foundation-${name}-${version}.tgz`;
    writeFileSync(join(dir, 'packages', file), `${name} ${version}`);
    const requires = Object.keys(pkg.dependencies ?? {}).filter((dep) => dep.startsWith('@forge-foundation/')).map((dep) => dep.split('/')[1]!);
    packages[name] = { name: `@forge-foundation/${name}`, version, file, sha256: '', requires, dependencies: {} };
  }
  writeFileSync(join(dir, 'catalog.json'), JSON.stringify({ version, packages, toolchain: { zod: '^4.2.0', typescript: '^7.1.2', '@types/node': '^22.18.0' } }));
  change(dir);
  return loadAssets(dir);
}

/** Edit a file by replacing text that must be there. */
export function edit(path: string, from: string | RegExp, to: string): void {
  const before = readFileSync(path, 'utf8');
  const after = before.replace(from, to);
  if (before === after) throw new Error(`Nothing to replace in ${path}`);
  writeFileSync(path, after);
}

export function newProject(t: TestContext, assets: Assets, blueprint = 'minimal-service'): string {
  const root = join(tempDir(t), 'my-app');
  create(planCreate(assets, { root, blueprint }));
  return root;
}

export const change = (plan: Plan, path: string) => plan.changes.find((item) => item.path === path);

/** Every file and its content, to prove that nothing else moved. */
export function snapshot(root: string, skip: RegExp = /^\.forge\/(history|transaction)/): Map<string, string> {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return new Map(files.map((entry) => join(entry.parentPath, entry.name)).map((path) => [relative(root, path).replaceAll('\\', '/'), path] as const)
    .filter(([name]) => !skip.test(name)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, path]) => [name, readFileSync(path, 'latin1')]));
}

export function put(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}
