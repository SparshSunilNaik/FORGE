// Shared by the scripts that exercise a packed FORGE from the outside.
import { spawn } from 'node:child_process';
import { existsSync, globSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const npmCli = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find((path) => path && /npm-cli\.js$/.test(path) && existsSync(path));

/** Run a program without a shell and collect its output. */
export function run(command, args, cwd, options = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let [output, stdout] = ['', ''];
    child.stdout.on('data', (data) => ((output += data), (stdout += data)));
    child.stderr.on('data', (data) => (output += data));
    child.once('error', fail);
    child.once('close', (code) => done({ code, output, stdout }));
    child.stdin.on('error', () => {});
    child.stdin.end(options.input ?? '');
  });
}
export const npm = (args, cwd) => (npmCli ? run(process.execPath, [npmCli, ...args], cwd) : run('npm', args, cwd));
export const git = (args, cwd) => run('git', ['-c', 'user.name=Check', '-c', 'user.email=check@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], cwd);

/** Install the packed CLI of a repository into its own folder and return a function that runs it. */
export async function installCli(repo, home) {
  const [tarball] = globSync('build/forge-foundation-cli-*.tgz', { cwd: repo });
  if (!tarball) throw new Error('Run "npm run build" first.');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'package.json'), '{ "private": true }');
  const installed = await npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', join(repo, tarball)], home);
  if (installed.code !== 0) throw new Error(installed.output);
  const cli = join(home, 'node_modules/@forge-foundation/cli/dist/main.js');
  return (args, cwd, options) => run(process.execPath, [cli, ...args], cwd, options);
}
