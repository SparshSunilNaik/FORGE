// Builds the FORGE CLI as one self-contained package in build/forge, and packs it to build/*.tgz.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = join(import.meta.dirname, '..');
const out = join(root, 'build/forge');
const node = (...args) => {
  const { status } = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
};
node('scripts/assets.mjs');
rmSync(join(root, 'build'), { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const { metafile } = await build({
  absWorkingDir: root, entryPoints: ['apps/cli/dist/main.js'], outdir: join(out, 'dist'), bundle: true, splitting: true, platform: 'node', format: 'esm', target: 'node22.18',
  chunkNames: 'chunk-[hash]', metafile: true, legalComments: 'none', logLevel: 'warning',
});
cpSync(join(root, 'apps/cli/assets'), join(out, 'assets'), { recursive: true });
for (const file of ['LICENSE', 'NOTICE']) cpSync(join(root, file), join(out, file));

/** Licences of everything that ended up inside the bundle. */
const homes = new Set();
const webInputs = JSON.parse(readFileSync(join(root, 'apps/cli/assets-inputs.json'), 'utf8'));
for (const input of [...Object.keys(metafile.inputs), ...webInputs]) {
  // Relative to the root, or absolute when it is on another drive.
  const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (match && !match[1].includes('@forge-foundation')) homes.add(match[1]);
}
const notices = [...homes].sort().map((home) => {
  const pkg = JSON.parse(readFileSync(resolve(root, home, 'package.json'), 'utf8'));
  const file = readdirSync(resolve(root, home)).find((name) => /^(licen[cs]e|copying)/i.test(name));
  if (!file) throw new Error(`${pkg.name} has no licence file, so it cannot be bundled without a decision.`);
  return `${pkg.name} ${pkg.version} (${pkg.license})\n\n${readFileSync(resolve(root, home, file), 'utf8').trim()}\n`;
});
writeFileSync(join(out, 'THIRD_PARTY_NOTICES.txt'), `The FORGE command line contains these packages.\n\n${notices.join(`\n${'-'.repeat(80)}\n\n`)}`);

const { name, version, description, license, engines } = JSON.parse(readFileSync(join(root, 'apps/cli/package.json'), 'utf8'));
writeFileSync(join(out, 'package.json'), `${JSON.stringify({ name, version, description, private: true, license, type: 'module', engines, bin: { forge: './dist/main.js' }, files: ['dist', 'assets', 'NOTICE', 'THIRD_PARTY_NOTICES.txt', 'README.md'] }, null, 2)}\n`);
if (existsSync(join(root, 'apps/cli/README.md'))) cpSync(join(root, 'apps/cli/README.md'), join(out, 'README.md'));
chmodSync(join(out, 'dist/main.js'), 0o755);

const npmCli = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find((path) => path && /npm-cli\.js$/.test(path) && existsSync(path));
const [command, prefix] = npmCli ? [process.execPath, [npmCli]] : ['npm', []];
const packed = spawnSync(command, [...prefix, 'pack', '--silent', '--pack-destination', join(root, 'build')], { cwd: out, encoding: 'utf8' });
if (packed.status !== 0) throw new Error(packed.stderr);
console.log(`Packed build/${packed.stdout.trim()}`);
