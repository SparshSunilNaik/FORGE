// Writes website/data/forge.json: the facts that the website shows. They come from the published archive of a release
// and from its tag, never from the working tree. Run it only to move the website to another release:
//   node website/data.mjs v1.0.1
import { build } from 'esbuild';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const tag = process.argv[2] ?? 'v1.0.1';
const REPO = 'SparshSunilNaik/FORGE';
const run = (command, args, cwd = root) => {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (status !== 0) throw new Error(`${command} ${args.join(' ')}: ${stderr}`);
  return stdout;
};
const tagged = (path) => run('git', ['show', `${tag}:${path}`]);

const dir = mkdtempSync(join(tmpdir(), 'forge-website-'));
try {
  const { assets, tagName, publishedAt } = JSON.parse(run('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'assets,tagName,publishedAt']));
  run('gh', ['release', 'download', tag, '--repo', REPO, '--dir', dir]);
  const archive = readdirSync(dir).find((name) => name.endsWith('.tgz'));
  const sha256 = createHash('sha256').update(readFileSync(join(dir, archive))).digest('hex');
  if (!readFileSync(join(dir, `${archive}.sha256`), 'utf8').startsWith(sha256)) throw new Error('The archive does not match its published checksum.');
  run('tar', ['-xzf', archive], dir);
  const cli = join(dir, 'package/dist/main.js');

  // The released workbench describes the released catalog.
  const workbench = spawn(process.execPath, [cli, 'workbench', '--port', '4390'], { env: { ...process.env, FORGE_HOME: join(dir, 'home') }, stdio: ['ignore', 'pipe', 'inherit'] });
  let catalog;
  try {
    const link = await new Promise((done, fail) => {
      let out = '';
      workbench.stdout.on('data', (chunk) => (out += chunk) && /#\/open\/\S+/.test(out) && done(/http\S+/.exec(out)[0]));
      workbench.once('exit', () => fail(new Error('The workbench did not start.')));
    });
    const response = await fetch(new URL('/api/catalog', link), { headers: { authorization: `Bearer ${link.split('/').at(-1)}` } });
    if (!response.ok) throw new Error(`/api/catalog: ${response.status}`);
    catalog = await response.json();
  } finally {
    workbench.kill('SIGINT');
  }

  // The signs that the workbench engraves on each part, as plain SVG.
  await build({
    stdin: { contents: "import { renderToStaticMarkup } from 'react-dom/server'; import { Face } from './apps/workbench/web/glyphs.tsx'; export const face = (id) => renderToStaticMarkup(<Face id={id} />);", loader: 'jsx', resolveDir: root },
    bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', outfile: join(dir, 'faces.cjs'), logLevel: 'warning',
  });
  const { face } = (await import(join(dir, 'faces.cjs'))).default;

  const sdk = Object.fromEntries(tagged('docs/sdk.md').split(/^## /m).slice(1).map((section) => {
    const [name, ...lines] = section.split('\n');
    return [name.trim(), lines.flatMap((line) => { const [, id, kind, purpose] = /^\| `([^`]+)` \| (\w+) \| (.*) \|$/.exec(line) ?? []; return id ? [{ name: id, kind, purpose: purpose.trim() }] : []; })];
  }));
  const vendored = new Map(catalog.packages.map((item) => [item.id, item]));
  const packages = run('git', ['ls-tree', '--name-only', `${tag}:packages`]).trim().split('\n').map((id) => {
    const pkg = JSON.parse(tagged(`packages/${id}/package.json`));
    const names = Object.keys(pkg.dependencies ?? {});
    return { id, name: pkg.name, description: pkg.description, requires: names.filter((name) => name.startsWith('@forge-foundation/')).map((name) => name.split('/')[1]), external: names.filter((name) => !name.startsWith('@forge-foundation/')), shipped: vendored.has(id), exports: sdk[id] ?? [] };
  });
  const commands = [...tagged('docs/cli.md').matchAll(/^\| \[`(\w+)`\]\(#\w+\) \| (.*) \|$/gm)].map(([, name, purpose]) => ({ name, purpose }));
  const data = {
    release: { tag: tagName, version: catalog.version, date: publishedAt.slice(0, 10), node: catalog.node, archive, sha256, bytes: assets.find((asset) => asset.name === archive).size, commit: run('git', ['rev-list', '-n1', tag]).trim() },
    blueprints: catalog.blueprints, capabilities: catalog.capabilities.map((item) => ({ ...item, face: face(item.id) })), packages, commands,
  };
  mkdirSync(join(root, 'website/data'), { recursive: true });
  writeFileSync(join(root, 'website/data/forge.json'), `${JSON.stringify(data, null, 1)}\n`);
  console.log(`${tag}: ${data.blueprints.length} blueprints, ${data.capabilities.length} capabilities, ${packages.length} packages (${vendored.size} in applications), ${commands.length} commands`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
