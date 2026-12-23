import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManagedProcess, readInstanceInfo } from '@forge-foundation/lifecycle';
import { parseVersion } from '@forge-foundation/core';
import { check, projectChecks, type Check } from './doctor.ts';
import type { Assets } from './assets.ts';
import { readManifest } from './manifest.ts';
import { npm, run } from './run.ts';
import { scanForSecrets } from './secrets-scan.ts';

export interface ReleaseReport {
  project: string;
  version: string;
  commit: string | null;
  at: string;
  node: string;
  platform: string;
  ready: boolean;
  checks: Check[];
}

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;

/** Every check of a release, in the order in which they run. */
export const RELEASE_CHECKS: ReadonlyArray<readonly [id: string, title: string]> = [
  ['git', 'Working tree'], ['version', 'Version'], ['documentation', 'Documentation'], ['secrets', 'Secrets'], ['contents', 'Release contents'],
  ['project.transaction', 'Interrupted changes'], ['project.version', 'FORGE version'], ['project.files', 'Generated files'], ['project.packages', 'FORGE packages'],
  ['project.lockfile', 'Lockfile'], ['project.configuration', 'Configuration'],
  ['typecheck', 'Type check'], ['tests', 'Tests'], ['build', 'Build'], ['smoke', 'Start and stop'], ['audit', 'Known vulnerabilities'],
];

/** Files that would be shared: what Git tracks, or could add. */
export async function trackedFiles(root: string): Promise<string[]> {
  const { code, stdout } = await run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, timeoutMs: 20_000 });
  if (code !== 0) throw new Error('This is not a Git repository.');
  return [...new Set(stdout.split('\0').filter(Boolean))].filter((path) => existsSync(join(root, path)));
}

/** Names that never belong in a release, whatever the ignore files say. */
const UNWANTED = /(^|\/)(node_modules|data|\.git|\.forge\/(history|transaction))\/|(^|\/)(\.env(?!\.example)[^/]*|local\.json|.*\.(db|sqlite|log)(-wal|-shm)?|\.DS_Store)$/;

/** Start the application on a free port with an empty data folder, wait until ready, then stop it. */
export async function smokeTest(root: string, envPrefix: string, hasHttp: boolean): Promise<string> {
  const dataDir = mkdtempSync(join(tmpdir(), 'forge-smoke-'));
  const env: Record<string, string> = { ...(process.env as Record<string, string>), [`${envPrefix}APP__DATA_DIR`]: dataDir, [`${envPrefix}LOGGING__FORMAT`]: 'json', [`${envPrefix}LOGGING__LEVEL`]: 'info', ...(hasHttp ? { [`${envPrefix}HTTP__PORT`]: '0' } : {}) };
  // Published by the application beside its lock, or else found in its log.
  const url = () => (readInstanceInfo(join(dataDir, 'app.lock')) as { url?: string } | undefined)?.url ?? /"url":"(http:[^"]+)"/.exec(child.outputTail)?.[1];
  const child: ManagedProcess = new ManagedProcess({
    command: process.execPath, args: ['src/main.ts'], cwd: root, env, ipc: true, readyTimeoutMs: 30_000, stopTimeoutMs: 15_000,
    ready: async (signal) => {
      if (!hasHttp) return readInstanceInfo(join(dataDir, 'app.lock'))?.state === 'running';
      const base = url();
      return base !== undefined && (await fetch(`${base}/readyz`, { signal })).status === 200;
    },
  });
  try {
    await child.start();
    const address = url();
    await child.stop();
    const { code } = await child.wait();
    if (code !== 0) throw new Error(`It stopped with exit code ${code}.`);
    if (readInstanceInfo(join(dataDir, 'app.lock'))?.state !== 'stopped') throw new Error('It did not shut down cleanly.');
    return address ? 'Started, became ready over HTTP, and stopped cleanly' : 'Started and stopped cleanly';
  } finally {
    await child.stop();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * Check whether a project is ready to release. It inspects, builds and tests; it never tags,
 * publishes or pushes anything.
 */
export async function releaseChecks(root: string, options: { assets?: Assets; onCheck?: (check: Check) => void } = {}): Promise<ReleaseReport> {
  const manifest = readManifest(root);
  const pkg = readJson(join(root, 'package.json'));
  const checks: Check[] = [];
  const add = async (...args: Parameters<typeof check>) => {
    const result = await check(...args);
    checks.push(result);
    options.onCheck?.(result);
    return result;
  };
  const git = (...args: string[]) => run('git', args, { cwd: root, timeoutMs: 20_000 });
  const head = await git('rev-parse', 'HEAD').catch(() => undefined);
  const commit = head?.code === 0 ? head.stdout.trim() : null;

  await add('git', 'Working tree', async () => {
    if (!commit) return ['fail', 'There is no commit to release.', 'Commit the project to Git.'];
    const { stdout } = await git('status', '--porcelain');
    const count = stdout.split('\n').filter(Boolean).length;
    return count ? ['fail', `${count} uncommitted changes`, 'Commit or discard them, so that the release matches a commit.'] : ['pass', `Clean at ${commit.slice(0, 12)}`];
  });
  await add('version', 'Version', async () => {
    parseVersion(String(pkg['version']));
    const lock = join(root, 'package-lock.json');
    if (!existsSync(lock)) return ['fail', 'There is no package-lock.json.', 'Run "npm install" and commit it.'];
    if (readJson(lock)['version'] !== pkg['version']) return ['fail', 'package.json and package-lock.json have different versions.', 'Run "npm install".'];
    const log = join(root, 'CHANGELOG.md');
    if (!existsSync(log) || !readFileSync(log, 'utf8').includes(String(pkg['version']))) return ['fail', `CHANGELOG.md does not mention ${pkg['version']}.`, 'Describe what changed in this version.'];
    if (commit && (await git('rev-parse', '-q', '--verify', `refs/tags/v${pkg['version']}`)).code === 0) {
      const tagged = (await git('rev-list', '-n', '1', `v${pkg['version']}`)).stdout.trim();
      if (tagged !== commit) return ['fail', `v${pkg['version']} is already tagged on another commit.`, 'Raise the version.'];
    }
    return ['pass', `${pkg['version']}, consistent`];
  });
  await add('documentation', 'Documentation', () => {
    const missing = ['README.md', 'SECURITY.md', 'CHANGELOG.md'].filter((name) => !existsSync(join(root, name)));
    return missing.length ? ['fail', `Missing: ${missing.join(', ')}`] : ['pass', 'README, SECURITY and CHANGELOG are present'];
  });
  await add('secrets', 'Secrets', async () => {
    const files = await trackedFiles(root);
    const found = scanForSecrets(root, files);
    if (found.length) return ['fail', found.slice(0, 5).map((item) => `${item.path}${item.line ? `:${item.line}` : ''} (${item.rule})`).join(', '), 'Remove them, and revoke any real secret that was committed.'];
    return ['pass', `Nothing suspicious in ${files.length} files`];
  });
  await add('contents', 'Release contents', async () => {
    const unwanted = (await trackedFiles(root)).filter((path) => UNWANTED.test(path));
    return unwanted.length ? ['fail', `Should not be shared: ${unwanted.slice(0, 5).join(', ')}`, 'Add them to .gitignore and remove them from Git.'] : ['pass', 'No local data or dependencies'];
  });
  for (const item of await projectChecks(root, options.assets)) {
    // Advice about this computer does not decide whether the source is ready.
    if (!['transaction', 'version', 'files', 'packages', 'lockfile', 'configuration'].includes(item.id)) continue;
    const renamed = { ...item, id: `project.${item.id}` };
    checks.push(renamed);
    options.onCheck?.(renamed);
  }
  if (checks.some((item) => item.id === 'project.packages' && item.status === 'fail')) {
    for (const [id, title] of [['typecheck', 'Type check'], ['tests', 'Tests'], ['build', 'Build'], ['smoke', 'Start and stop']] as const) {
      await add(id, title, () => ['fail', 'Not run, because dependencies are not in order.']);
    }
  } else {
    const script = (id: string, title: string, name: string, success: (output: string) => string) =>
      add(id, title, async () => {
        if (!pkg['scripts']?.[name]) return ['fail', `There is no "${name}" script in package.json.`];
        const { code, stdout, stderr } = await npm(['run', '--silent', name], { cwd: root, timeoutMs: 600_000 });
        return code === 0 ? ['pass', success(stdout)] : ['fail', `"npm run ${name}" failed: ${`${stdout}\n${stderr}`.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`];
      });
    await script('typecheck', 'Type check', 'typecheck', () => 'No errors');
    await script('tests', 'Tests', 'test', (output) => {
      const count = (word: string) => /** node:test's summary */ new RegExp(`^(?:ℹ|#) ${word} (\\d+)`, 'm').exec(output)?.[1];
      return count('pass') === undefined ? 'Passed' : `${count('pass')} passed, ${count('skipped') ?? 0} skipped`;
    });
    await script('build', 'Build', 'build', () => 'Built');
    await add('smoke', 'Start and stop', async () => ['pass', await smokeTest(root, manifest.envPrefix, Object.hasOwn(manifest.files, 'src/forge/http.ts'))]);
  }
  await add('audit', 'Known vulnerabilities', async () => {
    const { stdout } = await npm(['audit', '--omit=dev', '--json'], { cwd: root, timeoutMs: 60_000 });
    let counts: Record<string, number> | undefined;
    try {
      counts = (JSON.parse(stdout) as { metadata?: { vulnerabilities?: Record<string, number> } }).metadata?.vulnerabilities;
    } catch {
      // Reported below.
    }
    if (!counts) return ['fail', 'npm audit gave no result.', 'It needs a connection to the npm registry.'];
    const serious = (counts['high'] ?? 0) + (counts['critical'] ?? 0);
    if (serious) return ['fail', `${serious} high or critical`, 'Run "npm audit".'];
    return counts['total'] ? ['warn', `${counts['total']} low or moderate`, 'Run "npm audit".'] : ['pass', 'None known'];
  });
  return {
    project: manifest.name, version: String(pkg['version']), commit, at: new Date().toISOString(), node: process.versions.node, platform: `${process.platform}-${process.arch}`,
    ready: checks.every((item) => item.status !== 'fail'), checks,
  };
}

