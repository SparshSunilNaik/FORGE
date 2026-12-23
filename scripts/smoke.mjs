// Installs the packed CLI as a user would, away from this repository, and puts every blueprint
// through create, type check, tests, build and a real start and stop. Blueprints run in parallel.
import { spawn } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
const only = process.argv.slice(2);
const npmCli = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find((path) => path && /npm-cli\.js$/.test(path) && existsSync(path));

function run(command, args, cwd) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.once('error', fail);
    child.once('close', (code) => done({ code, output }));
  });
}
const npm = (args, cwd) => (npmCli ? run(process.execPath, [npmCli, ...args], cwd) : run('npm', args, cwd));

const [tarball] = globSync('build/forge-foundation-cli-*.tgz', { cwd: root });
if (!tarball) throw new Error('Run "npm run build" first.');
const work = mkdtempSync(join(tmpdir(), 'forge-smoke-'));
let failed = false;
try {
  const home = join(work, 'cli');
  mkdirSync(home);
  writeFileSync(join(home, 'package.json'), '{ "private": true }');
  const installed = await npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', join(root, tarball)], home);
  if (installed.code !== 0) throw new Error(installed.output);
  const cli = join(home, 'node_modules/@forge-foundation/cli/dist/main.js');
  const forge = (args, cwd) => run(process.execPath, [cli, ...args], cwd);
  const { data } = JSON.parse((await forge(['list', '--json'], work)).output);
  const ids = data.blueprints.map((item) => item.id).filter((id) => only.length === 0 || only.includes(id));
  await Promise.all(
    ids.map(async (id) => {
      const app = join(work, id);
      const t0 = performance.now();
      const steps = [
        ['create', () => forge(['create', id, '--blueprint', id, '--git'], work)],
        ['commit', async () => {
          await run('git', ['add', '-A'], app);
          return run('git', ['-c', 'user.name=Smoke', '-c', 'user.email=smoke@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Smoke test'], app);
        }],
        ['release checks', () => forge(['release', '--check'], app)],
        ['upgrade finds nothing to do', async () => {
          const result = await forge(['upgrade', '--dry-run'], app);
          return { ...result, code: result.code || (result.output.includes('Nothing to change') ? 0 : 1) };
        }],
      ];
      for (const [name, step] of steps) {
        const { code, output } = await step();
        if (code !== 0) {
          failed = true;
          console.error(`${id}: ${name} failed\n${output}`);
          return;
        }
        if (name === 'release checks') console.log(output.split('\n').map((line) => `${id}: ${line}`).join('\n'));
      }
      console.log(`${id}: in order after ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    }),
  );
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
if (failed) process.exit(1);
