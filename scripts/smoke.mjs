// Installs the packed CLI as a user would, away from this repository, and puts every blueprint
// through create, type check, tests, build and a real start and stop. Blueprints run in parallel.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, installCli } from './lib.mjs';

const root = join(import.meta.dirname, '..');
const only = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), 'forge-smoke-'));
let failed = false;
try {
  const forge = await installCli(root, join(work, 'cli'));
  const { data } = JSON.parse((await forge(['list', '--json'], work)).stdout);
  const ids = data.blueprints.map((item) => item.id).filter((id) => only.length === 0 || only.includes(id));
  await Promise.all(
    ids.map(async (id) => {
      const app = join(work, id);
      const t0 = performance.now();
      const steps = [
        ['create', () => forge(['create', id, '--blueprint', id, '--git'], work)],
        ['commit', async () => {
          await git(['add', '-A'], app);
          return git(['commit', '-qm', 'Smoke test'], app);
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
