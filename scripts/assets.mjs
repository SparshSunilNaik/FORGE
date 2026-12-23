// Collects everything the CLI puts into projects: package tarballs, capabilities, blueprints, workbench.
// Usage: node scripts/assets.mjs [output folder]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describeSettings } from './settings.mjs';
import { buildWeb } from './web.mjs';

const root = join(import.meta.dirname, '..');
const out = resolve(process.argv[2] ?? join(root, 'apps/cli/assets'));
const SCOPE = '@forge-foundation/';
/** Used by the CLI itself, never by generated applications. */
const INTERNAL = new Set(['project']);

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const names = readdirSync(join(root, 'packages')).filter((name) => !INTERNAL.has(name) && existsSync(join(root, 'packages', name, 'package.json'))).sort();

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'packages'), { recursive: true });
// The licence travels with every package, and with every project that contains them.
for (const file of ['LICENSE', 'NOTICE']) for (const target of [out, ...names.map((name) => join(root, 'packages', name))]) cpSync(join(root, file), join(target, file));
const bundled = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find((path) => path && /npm-cli\.js$/.test(path) && existsSync(path));
const [command, prefix] = bundled ? [process.execPath, [bundled]] : ['npm', []];
const pack = spawnSync(command, [...prefix, 'pack', '--silent', '--ignore-scripts', '--pack-destination', join(out, 'packages'), ...names.flatMap((name) => ['-w', `packages/${name}`])], { cwd: root, encoding: 'utf8' });
if (pack.status !== 0) {
  console.error(pack.stderr || pack.error);
  process.exit(1);
}

const packages = {};
for (const name of names) {
  const pkg = JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));
  const file = `forge-foundation-${name}-${pkg.version}.tgz`;
  const dependencies = Object.entries(pkg.dependencies ?? {});
  packages[name] = {
    name: pkg.name,
    version: pkg.version,
    file,
    sha256: createHash('sha256').update(readFileSync(join(out, 'packages', file))).digest('hex'),
    requires: dependencies.filter(([dep]) => dep.startsWith(SCOPE)).map(([dep]) => dep.slice(SCOPE.length)),
    dependencies: Object.fromEntries(dependencies.filter(([dep]) => !dep.startsWith(SCOPE))),
  };
}
const { devDependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const toolchain = { zod: packages.core.dependencies.zod, typescript: devDependencies.typescript, '@types/node': devDependencies['@types/node'] };
writeFileSync(join(out, 'catalog.json'), `${JSON.stringify({ version, packages, toolchain }, null, 2)}\n`);
for (const kind of ['capabilities', 'blueprints']) {
  cpSync(join(root, kind), join(out, kind), { recursive: true, filter: (path) => !/(^|[\\/])(\.DS_Store|node_modules|data)$/.test(path) });
}
writeFileSync(join(out, 'settings.json'), `${JSON.stringify(await describeSettings(out), null, 2)}\n`);
const { inputs } = await buildWeb(join(out, 'workbench'));
// The bundle lists the licences of everything that went in.
writeFileSync(join(root, 'apps/cli/assets-inputs.json'), JSON.stringify(Object.keys(inputs)));
console.log(`Assets for FORGE ${version}: ${names.length} packages in ${out}`);
