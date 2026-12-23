// Sets one version for every package, their references to each other, and the CLI.
// Usage: node scripts/set-version.mjs 1.2.3
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error('Usage: node scripts/set-version.mjs <major.minor.patch>');
  process.exit(1);
}
for (const file of ['package.json', ...globSync('{packages,apps}/*/package.json', { cwd: root })]) {
  const path = join(root, file);
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  pkg.version = version;
  for (const section of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(pkg[section] ?? {})) if (name.startsWith('@forge-foundation/')) pkg[section][name] = version;
  }
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}
for (const file of globSync('{packages,apps}/*/src/version.ts', { cwd: root })) {
  writeFileSync(join(root, file), `// Written by scripts/set-version.mjs.\nexport const VERSION = '${version}';\n`);
}
for (const file of ['python/pyproject.toml', 'python/forge_client/__init__.py']) {
  const path = join(root, file);
  writeFileSync(path, readFileSync(path, 'utf8').replace(/^((?:__)?version(?:__)? = )"[^"]*"/m, `$1"${version}"`));
}
console.log(`Set ${version}. Now run "npm install" to update the lockfile, and describe the version in CHANGELOG.md.`);
