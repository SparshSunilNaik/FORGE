import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ForgeError } from '@forge-foundation/core';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  /** Show output live instead of only capturing it. */
  inherit?: boolean;
}

/** Run a program without a shell, so that arguments are never interpreted. */
export function run(command: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd, env: { ...process.env, ...options.env }, shell: false, windowsHide: true, stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    let [stdout, stderr] = ['', ''];
    child.stdout?.setEncoding('utf8').on('data', (text: string) => (stdout = (stdout + text).slice(-4_000_000)));
    child.stderr?.setEncoding('utf8').on('data', (text: string) => (stderr = (stderr + text).slice(-4_000_000)));
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => child.kill('SIGKILL'), options.timeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(new ForgeError('COMMAND_UNAVAILABLE', `Could not run "${command}".`, { category: 'unavailable', cause: error }));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? (signal === 'SIGINT' ? 130 : 1), stdout, stderr });
    });
  });
}

/**
 * How to start npm. On Windows npm is a batch file, which cannot be started safely without a
 * shell, so npm's own JavaScript entry point is run with Node.js on every platform that has it.
 */
export function npmCommand(): [string, string[]] {
  const candidates = [
    process.env['npm_execpath'],
    join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
  ];
  const cli = candidates.find((path) => path && /npm-cli\.js$/.test(path) && existsSync(path));
  if (cli) return [process.execPath, [cli]];
  if (process.platform === 'win32') throw new ForgeError('NPM_NOT_FOUND', 'npm was not found next to Node.js.', { category: 'unavailable', hint: 'Reinstall Node.js with npm.' });
  return ['npm', []];
}

export function npm(args: string[], options: RunOptions): Promise<RunResult> {
  const [command, prefix] = npmCommand();
  return run(command, [...prefix, ...args], options);
}

/**
 * Install without running packages' install scripts: nothing FORGE uses needs them. With `alone`, npm
 * ignores a workspace in a folder above, which it would otherwise install and take settings from.
 */
export async function installDependencies(root: string, { alone, ...options }: { inherit?: boolean; alone?: boolean } = {}): Promise<void> {
  const result = await npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', ...(alone ? ['--no-workspaces'] : [])], { cwd: root, timeoutMs: 300_000, ...options });
  if (result.code !== 0) {
    throw new ForgeError('INSTALL_FAILED', 'npm could not install the dependencies.', {
      category: 'unavailable', details: { output: result.stderr.slice(-2000) }, hint: 'The project files are in place. Fix the problem and run "npm install" there.',
    });
  }
}

export interface AppFacts {
  dataDir: string;
  lock: string;
  database?: string;
  schema?: Record<string, number>;
  backups?: { dir: string; keep: number; maxAgeDays: number };
  model?: { provider: string; baseUrl: string; model: string };
  settings: Array<{ path: string; value: unknown; source: string }>;
}

/** Ask the application itself, so that its configuration is read in one way only. Runs project code. */
export async function describeApp(root: string): Promise<AppFacts> {
  if (!existsSync(join(root, 'node_modules'))) {
    throw new ForgeError('NOT_INSTALLED', 'The project’s dependencies are not installed.', { category: 'unavailable', hint: 'Run "npm install" in the project.' });
  }
  const result = await run(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/forge/describe.ts'], { cwd: root, timeoutMs: 20_000 });
  if (result.code !== 0) {
    const reason = /(?:Error|ForgeError)(?: \[[^\]]*\])?: ([\s\S]*?)\n\s+at /.exec(result.stderr)?.[1] ?? result.stderr.trim().split('\n').at(-1) ?? 'unknown';
    throw new ForgeError('APP_NOT_READABLE', `The application could not describe itself: ${reason.slice(0, 1000)}`, { category: 'validation' });
  }
  return JSON.parse(result.stdout) as AppFacts;
}
