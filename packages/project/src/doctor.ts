import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions, errorMessage, isForgeError, satisfies, sha256 } from '@forge-foundation/core';
import { isLocked } from '@forge-foundation/lifecycle';
import { openDatabase, schemaVersions } from '@forge-foundation/storage';
import { listBackups } from '@forge-foundation/backup';
import { pendingTransaction } from './apply.ts';
import type { Assets } from './assets.ts';
import { readManifest, type Manifest } from './manifest.ts';
import { fileStates, sourceFiles } from './operations.ts';
import { NODE_RANGE } from './render.ts';
import { describeApp, npm, run, type AppFacts } from './run.ts';

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  message: string;
  hint?: string;
}

type Outcome = [CheckStatus, string, string?];

/** Run one check. A check that cannot run is a failure, never a silent pass. */
export async function check(id: string, title: string, fn: () => Outcome | Promise<Outcome>): Promise<Check> {
  try {
    const [status, message, hint] = await fn();
    return { id, title, status, message, ...(hint ? { hint } : {}) };
  } catch (error) {
    return { id, title, status: 'fail', message: errorMessage(error), ...(isForgeError(error) && error.hint ? { hint: error.hint } : {}) };
  }
}

/** Whether something answers at a URL. Only used for addresses the user configured, and Ollama's default. */
async function reachable(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1_500), redirect: 'manual' });
    return true;
  } catch {
    return false;
  }
}

export function environmentChecks(): Promise<Check[]> {
  return Promise.all([
    check('node', 'Node.js', () =>
      satisfies(process.versions.node, NODE_RANGE)
        ? ['pass', `Node.js ${process.versions.node} on ${process.platform} ${process.arch}`]
        : ['fail', `Node.js ${process.versions.node} is too old.`, `Install Node.js ${NODE_RANGE.slice(2)} or newer.`],
    ),
    check('npm', 'npm', async () => {
      const { code, stdout } = await npm(['--version'], { cwd: process.cwd(), timeoutMs: 15_000 });
      return code === 0 ? ['pass', `npm ${stdout.trim()}`] : ['fail', 'npm does not work.', 'Reinstall Node.js with npm.'];
    }),
    check('git', 'Git', async () => {
      const result = await run('git', ['--version'], { cwd: process.cwd(), timeoutMs: 10_000 }).catch(() => undefined);
      return result?.code === 0 ? ['pass', result.stdout.trim()] : ['warn', 'Git was not found.', 'Release checks need it. Everything else works without it.'];
    }),
    check('ollama', 'Ollama', async () =>
      (await reachable('http://127.0.0.1:11434/api/version'))
        ? ['pass', 'Answering at 127.0.0.1:11434']
        : ['skip', 'Not running at 127.0.0.1:11434', 'Only applications that use local models need it.'],
    ),
  ]);
}

export async function projectChecks(root: string, assets?: Assets): Promise<Check[]> {
  const checks: Check[] = [];
  const add = async (id: string, title: string, fn: () => Outcome | Promise<Outcome>) => void checks.push(await check(id, title, fn));

  await add('transaction', 'Interrupted changes', () => {
    const pending = pendingTransaction(root);
    return pending ? ['fail', `"${pending.action}" was interrupted.`, 'Run "forge upgrade --recover".'] : ['pass', 'None'];
  });
  let manifest: Manifest | undefined;
  await add('manifest', 'Manifest', () => {
    manifest = readManifest(root);
    return ['pass', `${manifest.name}, ${manifest.blueprint ? `blueprint ${manifest.blueprint.id}` : 'adopted project'}, FORGE ${manifest.forgeVersion}`];
  });
  if (!manifest) return checks;
  const { forgeVersion, files, packageJson } = manifest;

  if (assets) {
    await add('version', 'FORGE version', () => {
      const order = compareVersions(forgeVersion, assets.version);
      if (order === 0) return ['pass', `Project and CLI both use ${forgeVersion}`];
      return order < 0
        ? ['warn', `The project uses ${forgeVersion}; this CLI has ${assets.version}.`, 'See what would change with "forge upgrade --dry-run".']
        : ['fail', `The project uses ${forgeVersion}, newer than this CLI (${assets.version}).`, 'Upgrade the FORGE CLI.'];
    });
  }
  await add('files', 'Generated files', () => {
    const states = fileStates(root, manifest!).filter((file) => file.owner === 'forge');
    const missing = states.filter((file) => file.state === 'missing').map((file) => file.path);
    const changed = states.filter((file) => file.state === 'changed').map((file) => file.path);
    if (missing.length) return ['fail', `Missing: ${missing.join(', ')}`, 'Run "forge upgrade" to restore them.'];
    if (changed.length) return ['warn', `You changed ${changed.join(', ')}`, 'This is allowed. Upgrades will merge your changes or ask.'];
    return ['pass', `${states.length} files as generated`];
  });
  await add('packages', 'FORGE packages', () => {
    const wrong: string[] = [];
    for (const [path, record] of Object.entries(files)) {
      if (path.startsWith('vendor/') && existsSync(join(root, path)) && sha256(readFileSync(join(root, path))) !== record.sha256) wrong.push(path);
    }
    if (wrong.length) return ['fail', `Altered since FORGE wrote them: ${wrong.join(', ')}`, 'Restore them from version control.'];
    if (!existsSync(join(root, 'node_modules'))) return ['fail', 'Dependencies are not installed.', 'Run "npm install".'];
    const stale = Object.keys(packageJson.dependencies).filter((name) => {
      if (!name.startsWith('@forge-foundation/')) return false;
      try {
        const { version } = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')) as { version: string };
        return !packageJson.dependencies[name]!.includes(`-${version}.tgz`);
      } catch {
        return true;
      }
    });
    return stale.length ? ['fail', `Installed versions do not match: ${stale.join(', ')}`, 'Run "npm install".'] : ['pass', 'Vendored, unaltered and installed'];
  });
  await add('lockfile', 'Lockfile', () => {
    const path = join(root, 'package-lock.json');
    if (!existsSync(path)) return ['warn', 'There is no package-lock.json.', 'Run "npm install" and commit the file for repeatable installs.'];
    const { packages = {} } = JSON.parse(readFileSync(path, 'utf8')) as { packages?: Record<string, { resolved?: string }> };
    // FORGE packages are not on a public registry, so one that came from there is somebody else's.
    const foreign = Object.entries(packages).filter(([name, entry]) => /node_modules\/@forge-foundation\/[^/]+$/.test(name) && !entry.resolved?.startsWith('file:'));
    return foreign.length
      ? ['fail', `Not from this project's vendor folder: ${foreign.map(([name]) => name).join(', ')}`, 'Delete node_modules and package-lock.json, then run "npm install".']
      : ['pass', 'FORGE packages come from vendor/forge'];
  });

  // Shown only when there is something to do: applications made before 1.0 kept their session in a cookie.
  const cookies = sourceFiles(root).filter((path) => {
    try {
      return path.startsWith('src/') && /\b(serializeCookie|sessionCookieName)\b|\.redeem\(|['"`]set-cookie['"`]/i.test(readFileSync(join(root, path), 'utf8'));
    } catch {
      return false; // Not readable here. The checks of files and of the configuration say so.
    }
  });
  if (cookies.length) {
    await add('sign-in', 'Sign-in', () => ['warn', `${cookies.join(', ')} keeps the sign-in in a cookie. Browsers send it to every server on this computer, and any of them could act as you.`, 'Follow "From 0.9 to 1.0" on the page "Upgrades" of the FORGE documentation.']);
  }
  let facts: AppFacts | undefined;
  await add('configuration', 'Configuration', async () => {
    facts = await describeApp(root);
    const changed = facts.settings.filter((setting) => setting.source !== 'schema default').length;
    return ['pass', `Valid, with ${changed} of ${facts.settings.length} settings set explicitly`];
  });
  if (!facts) return checks;
  const { lock, database, schema, backups, model } = facts;
  await add('instance', 'Running instance', () => (isLocked(lock) ? ['pass', 'The application is running'] : ['pass', 'The application is not running']));
  if (database) {
    await add('database', 'Database', () => {
      if (!existsSync(database)) return ['skip', 'Not created yet. It appears when the application first starts.'];
      if (process.platform !== 'win32' && (statSync(database).mode & 0o077) !== 0) return ['warn', 'Other users of this computer can read the database.', `Run: chmod 600 "${database}"`];
      const db = openDatabase({ path: database, readOnly: true });
      try {
        const problems = db.integrityProblems();
        if (problems.length) return ['fail', `Damaged: ${problems[0]}`, 'Restore a backup with "forge restore".'];
        const newer = Object.entries(schemaVersions(db)).filter(([name, version]) => version > (schema?.[name] ?? 0));
        if (newer.length) return ['fail', `Written by a newer version of the application (${newer.map(([name]) => name).join(', ')}).`, 'Run the newer version, or restore an older backup.'];
        return ['pass', 'Intact, and its schema is supported'];
      } finally {
        db.close();
      }
    });
  }
  if (backups) {
    await add('backups', 'Backups', () => {
      const [latest] = listBackups(backups.dir);
      if (!latest) return database && existsSync(database) ? ['warn', 'There are no backups.', 'Run "forge backup".'] : ['skip', 'Nothing to back up yet'];
      const days = Math.floor((Date.now() - Date.parse(latest.manifest.createdAt)) / 86_400_000);
      return [days > 7 ? 'warn' : 'pass', `The latest is ${days === 0 ? 'from today' : `${days} days old`}`, ...(days > 7 ? ['Run "forge backup".'] : [])] as unknown as Outcome;
    });
  }
  if (model) {
    await add('model', 'Model endpoint', async () =>
      (await reachable(model.baseUrl)) ? ['pass', `${model.provider} answers at ${model.baseUrl}`] : ['warn', `${model.provider} does not answer at ${model.baseUrl}`, 'Start it, or change models.baseUrl.'],
    );
  }
  return checks;
}
