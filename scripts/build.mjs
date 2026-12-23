// Compiles every package. Later steps (CLI bundle, assets) are added by scripts/bundle.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const run = (args) => {
  const { status } = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
};
run([join('node_modules', 'typescript', 'bin', 'tsc'), '-b']);
if (existsSync(join(root, 'scripts', 'bundle.mjs')) && !process.argv.includes('--packages')) run([join('scripts', 'bundle.mjs')]);
