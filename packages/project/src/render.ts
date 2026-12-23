import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getBlueprint, listFiles, resolveCapabilities, resolvePackages, type Assets, type CapabilityAsset, type Owner } from './assets.ts';
import { isBinary, type Manifest } from './manifest.ts';

export interface RenderedFile {
  owner: Owner;
  content: Buffer;
}

export interface Selection {
  name: string;
  envPrefix: string;
  blueprint: string | null;
  capabilities: readonly string[];
}

export interface Rendered {
  files: Map<string, RenderedFile>;
  packageJson: Manifest['packageJson'];
  /** Every capability included, requirements first. */
  resolved: CapabilityAsset[];
}

export const NODE_RANGE = '>=22.18.0';
export const vendorPath = (file: string) => `vendor/forge/${file}`;

const camel = (id: string) => id.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

function fill(text: string, selection: Selection): string {
  const values: Record<string, string> = {
    name: selection.name,
    envPrefix: selection.envPrefix,
    title: selection.name.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' '),
  };
  return text.replace(/__FORGE_(NAME|TITLE|ENV_PREFIX)__/g, (_, key: string) => values[camel(key.toLowerCase().replace('_', '-'))]!);
}

/** `src/forge/index.ts`: puts the selected capabilities together. */
function composition(selection: Selection, resolved: CapabilityAsset[]): string {
  const modules = resolved.filter((capability) => capability.module !== undefined);
  const has = (id: string) => resolved.some((capability) => capability.id === id);
  const lines = [
    '// Written by FORGE. "forge add", "forge remove" and "forge upgrade" replace this file.',
    "import type { Capability } from '@forge-foundation/core';",
    ...(has('storage') ? ["import { supportedVersions } from '@forge-foundation/storage';"] : []),
    "import { z } from 'zod';",
    "import { ownSettings } from '../settings.ts';",
    "import { foundation, foundationSettings, inData, load, type Shared } from './foundation.ts';",
    ...modules.map(({ id, module }) => `import * as ${camel(id)} from './${module}.ts';`),
    '',
    "export { appLogger, inData, projectRoot } from './foundation.ts';",
    '',
    'export const settingsSchema = z.strictObject({',
    '  ...foundationSettings,',
    ...modules.filter(({ hasSettings }) => hasSettings).map(({ id }) => `  ${camel(id)}: ${camel(id)}.settings,`),
    '  ...ownSettings,',
    '});',
    'export type Settings = z.output<typeof settingsSchema>;',
    '',
    'const shared: Shared = {',
    `  migrations: [${modules.filter(({ migrations }) => migrations).map(({ id }) => `...${camel(id)}.migrations`).join(', ')}],`,
    '};',
    '',
    '/** Environment variables start with this prefix, for example to set `app.dataDir`: PREFIX_APP__DATA_DIR. */',
    `export const ENV_PREFIX = '${selection.envPrefix}';`,
    '',
    'export const loadSettings = (overrides: Record<string, unknown> = {}) => load(settingsSchema, ENV_PREFIX, overrides);',
    '',
    `export type CapabilityName = ${modules.length ? modules.map(({ id }) => `'${id}'`).join(' | ') : 'never'};`,
    '',
    '/** Pass a replacement to swap one capability, for example a scripted model in tests. */',
    'export function forgeCapabilities(settings: Settings, replace: Partial<Record<CapabilityName, Capability<any>>> = {}): Capability<any>[] {',
    '  const parts: Array<Capability<any> | Capability<any>[]> = [',
    '    foundation(settings),',
    ...modules.map(({ id }) => `    replace['${id}'] ?? ${camel(id)}.create(settings${id === 'storage' ? ', shared' : ''}),`),
    '  ];',
    '  return parts.flat();',
    '}',
    '',
    ...(has('storage') ? ['/** All tables: those of the capabilities and yours. */', 'export const migrationSets = storage.allMigrations(shared);', ''] : []),
    '/** Facts for the FORGE CLI. Contains no secrets. */',
    'export function describeApp(settings: Settings) {',
    '  return {',
    '    dataDir: inData(settings),',
    "    lock: inData(settings, 'app.lock'),",
    ...(has('storage') ? ['    database: storage.databasePath(settings),', '    schema: supportedVersions(migrationSets),'] : []),
    ...(has('backup') ? ['    backups: { dir: backup.backupDir(settings), keep: settings.backup.keep, maxAgeDays: settings.backup.maxAgeDays },'] : []),
    ...(has('models') ? ['    model: { provider: settings.models.provider, baseUrl: settings.models.baseUrl, model: settings.models.model },'] : []),
    '  };',
    '}',
    '',
  ];
  if (!has('storage')) lines.splice(lines.indexOf('const shared: Shared = {'), 4);
  const text = lines.join('\n');
  return has('storage') ? text : text.replace(', load, type Shared }', ', load }');
}

/** Work out the complete contents of a project. Pure: the same inputs always give the same bytes. */
export function render(assets: Assets, selection: Selection): Rendered {
  const files = new Map<string, RenderedFile>();
  const blueprint = selection.blueprint === null ? undefined : getBlueprint(assets, selection.blueprint);
  const chosen = resolveCapabilities(assets, selection.capabilities);
  const foundation = assets.capabilities.get('foundation')!;
  const put = (path: string, owner: Owner, content: Buffer) =>
    files.set(path, { owner, content: isBinary(path) ? content : Buffer.from(fill(content.toString('utf8').replace(/\r\n/g, '\n'), selection)) });

  for (const capability of [foundation, ...chosen]) {
    for (const file of capability.files) {
      // An adopted project keeps its own compiler settings and git files.
      if (selection.blueprint === null && !file.to.startsWith('src/')) continue;
      put(file.to, file.owner, readFileSync(join(capability.dir, file.from)));
    }
  }
  // A blueprint's own version of an extension file replaces the generic one.
  if (blueprint) {
    for (const path of listFiles(blueprint.dir)) put(path.replace(/(^|\/)_(gitignore|env)/, '$1.$2'), 'you', readFileSync(join(blueprint.dir, path)));
  }
  put('src/forge/index.ts', 'forge', Buffer.from(composition(selection, chosen)));

  const direct = new Set([foundation, ...chosen].flatMap((capability) => capability.packages));
  if (blueprint) direct.add('testing');
  const dependencies: Record<string, string> = {};
  for (const name of resolvePackages(assets, direct)) {
    const entry = assets.catalog.packages[name]!;
    dependencies[entry.name] = `file:${vendorPath(entry.file)}`;
    put(vendorPath(entry.file), 'forge', readFileSync(join(assets.dir, 'packages', entry.file)));
  }
  // They cover what FORGE brings: the archives, src/forge and the files a blueprint starts with. The rest is the owner's to license.
  for (const file of ['LICENSE', 'NOTICE']) put(vendorPath(file), 'forge', readFileSync(join(assets.dir, file)));
  const { zod, ...toolchain } = assets.catalog.toolchain;
  return {
    files,
    resolved: chosen,
    packageJson: {
      dependencies: { ...dependencies, zod: zod!, ...blueprint?.dependencies },
      devDependencies: blueprint ? toolchain : {},
      scripts: blueprint
        ? { start: 'node src/main.ts', dev: 'node --watch src/main.ts', test: 'node --test --test-timeout=60000 "test/**/*.test.ts"', typecheck: 'tsc', build: 'tsc -p tsconfig.build.json', ...blueprint.scripts }
        : {},
    },
  };
}
