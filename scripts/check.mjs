// Checks that hold for the repository as a whole and that neither the compiler nor the tests cover.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const problems = [];
const read = (path) => readFileSync(join(root, path), 'utf8');
const json = (path) => JSON.parse(read(path));
const SCOPE = '@forge-foundation/';
const { version } = json('package.json');

const units = globSync('{packages,apps}/*/package.json', { cwd: root }).map((file) => ({ dir: file.replaceAll('\\', '/').replace('/package.json', ''), pkg: json(file) }));
// The text of https://www.apache.org/licenses/LICENSE-2.0.txt, unchanged.
for (const file of ['LICENSE', 'python/LICENSE']) if (createHash('sha256').update(read(file)).digest('hex') !== 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30') problems.push(`${file}: differs from the official Apache License 2.0`);
if (read('NOTICE') !== read('python/NOTICE')) problems.push('python/NOTICE: differs from NOTICE');
const graph = new Map();
for (const { dir, pkg } of units) {
  const declared = new Set(Object.keys(pkg.dependencies ?? {}));
  graph.set(pkg.name, [...declared].filter((name) => name.startsWith(SCOPE)));
  if (pkg.version !== version) problems.push(`${dir}: version ${pkg.version} differs from ${version}`);
  if (pkg.license !== 'Apache-2.0') problems.push(`${dir}: its license must be Apache-2.0`);
  if (pkg.private !== true) problems.push(`${dir}: must stay private until the owner decides to publish`);
  if (pkg.scripts?.install || pkg.scripts?.postinstall || pkg.scripts?.preinstall) problems.push(`${dir}: install scripts are not allowed`);
  if (existsSync(join(root, dir, 'src/version.ts')) && !read(`${dir}/src/version.ts`).includes(`'${version}'`)) problems.push(`${dir}/src/version.ts: run scripts/set-version.mjs`);
  const sources = globSync(`${dir}/src/**/*.{ts,tsx}`, { cwd: root });
  if (sources.length === 0) problems.push(`${dir}: has no source`);
  if (globSync(`${dir}/test/**/*.test.ts`, { cwd: root }).length === 0) problems.push(`${dir}: has no tests`);
  const used = new Set();
  for (const file of sources) {
    const text = read(file);
    for (const [, name] of text.matchAll(/(?:from|import)\s*\(?\s*'([^'.][^']*)'/g)) {
      if (name.startsWith('node:')) continue;
      const base = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
      used.add(base);
      if (!declared.has(base) && !(dir === 'apps/workbench' && pkg.devDependencies?.[base])) problems.push(`${file}: imports ${base}, which ${dir}/package.json does not list`);
    }
    if (/\b(TODO|FIXME|XXX)\b/.test(text)) problems.push(`${file}: has an unfinished marker`);
  }
  for (const name of declared) if (!used.has(name)) problems.push(`${dir}: lists ${name} but never imports it`);
}

const visit = (name, trail) => {
  if (trail.includes(name)) return void problems.push(`Circular dependency: ${[...trail.slice(trail.indexOf(name)), name].join(' -> ')}`);
  for (const next of graph.get(name) ?? []) visit(next, [...trail, name]);
};
for (const name of graph.keys()) visit(name, []);

for (const id of readdirSync(join(root, 'capabilities'))) {
  if (id.startsWith('.')) continue;
  const data = json(`capabilities/${id}/capability.json`);
  for (const file of data.files) if (!existsSync(join(root, 'capabilities', id, file.from))) problems.push(`capabilities/${id}: ${file.from} is missing`);
  // What a template imports has to be installed with it.
  const known = new Set(['zod', ...data.packages.map((name) => SCOPE + name), ...json('capabilities/foundation/capability.json').packages.map((name) => SCOPE + name)]);
  const add = (other) => json(`capabilities/${other}/capability.json`).requires.concat(other).forEach((name) => {
    json(`capabilities/${name}/capability.json`).packages.forEach((item) => known.add(SCOPE + item));
    if (name !== other) add(name);
  });
  data.requires.forEach(add);
  for (const file of data.files.filter((item) => item.from.endsWith('.ts'))) {
    for (const [, name] of read(`capabilities/${id}/${file.from}`).matchAll(/from '(@[^/']+\/[^/']+|[a-z][^/':]*)'/g)) if (!known.has(name)) problems.push(`capabilities/${id}/${file.from}: imports ${name}, which it does not bring`);
  }
}

// Pages of blueprints are plain JavaScript that no compiler sees. A name that nobody declared stops them.
const pages = globSync('blueprints/*/files/public/**/*.js', { cwd: root });
const compiled = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--ignoreConfig', '--noEmit', '--allowJs', '--checkJs', '--pretty', 'false', '--target', 'esnext', '--module', 'esnext', '--moduleDetection', 'force', '--lib', 'esnext,dom,dom.iterable', '--types', '', ...pages], { cwd: root, encoding: 'utf8' });
if (compiled.error || !/^(blueprints.*error TS\d+|$)/m.test(compiled.stdout)) problems.push(`The pages of the blueprints could not be read: ${compiled.stdout}${compiled.stderr}`);
for (const [, place, name] of compiled.stdout.matchAll(/^(\S+)\(\d+,\d+\): error TS(?:2304|2552|18004): .*?'([^']+)'/gm)) problems.push(`${place}: uses ${name}, which nothing declares`);

const project = await import('../packages/project/dist/index.js');
const { stdout } = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
for (const { path, line, rule } of project.scanForSecrets(root, stdout.split('\0').filter(Boolean))) problems.push(`${path}:${line}: looks like a secret (${rule})`);
const lock = json('package-lock.json');
for (const [name, entry] of Object.entries(lock.packages)) {
  if (name.includes(`node_modules/${SCOPE}`) && !entry.link) problems.push(`package-lock.json: ${name} is not from this repository`);
  if (entry.resolved && !entry.link && !entry.resolved.startsWith('https://registry.npmjs.org/')) problems.push(`package-lock.json: ${name} comes from ${entry.resolved}`);
}

for (const script of ['contracts', 'docs']) {
  const { status, stderr } = spawnSync(process.execPath, [`scripts/${script}.mjs`, '--check'], { cwd: root, encoding: 'utf8' });
  if (status !== 0) problems.push(stderr.trim());
}
for (const file of ['python/pyproject.toml', 'python/forge_client/__init__.py']) if (!read(file).includes(`version = "${version}"`) && !read(file).includes(`__version__ = "${version}"`)) problems.push(`${file}: run scripts/set-version.mjs`);
if (problems.length) {
  console.error(problems.map((problem) => `- ${problem}`).join('\n'));
  process.exit(1);
}
console.log(`${units.length} packages: boundaries, versions, templates, lockfile and secrets are in order.`);
