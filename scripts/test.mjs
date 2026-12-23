// Runs test files in parallel. Usage: node scripts/test.mjs [name...] [--live]
// Names select packages or apps. Live tests need a real service and never run by default.
import { spawnSync } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const names = args.filter((arg) => !arg.startsWith('--'));
const suffix = args.includes('--live') ? 'live' : 'test';
const files = globSync(`{packages,apps}/*/test/**/*.${suffix}.ts`, { cwd: root })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => names.length === 0 || names.includes(file.split('/')[1]))
  .sort();
if (files.length === 0) {
  console.error('No test files match.');
  process.exit(1);
}
if (!existsSync(join(root, 'packages/core/dist/index.js'))) {
  console.error('Run "npm run build" first: tests use the built packages.');
  process.exit(1);
}
const { status } = spawnSync(
  process.execPath,
  // The limit is also for each file as a whole, and installing a project takes a minute on some CI machines.
  ['--test', '--test-timeout=400000', '--disable-warning=ExperimentalWarning', ...files],
  { cwd: root, stdio: 'inherit' },
);
process.exit(status ?? 1);
