// A real application from creation to release, with real npm installs. Needs the npm registry or its cache.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ManagedProcess, readInstanceInfo, safeEnvironment } from '@forge-foundation/lifecycle';
import { run } from '@forge-foundation/project';
import { onCleanup, tempDir } from '@forge-foundation/testing';
import { EXIT } from '../dist/cli.js';
import { forge } from './helpers.ts';

test('create, run, back up, restore, extend and release', { timeout: 240_000 }, async (t) => {
  const dir = tempDir(t);
  const app = join(dir, 'app');
  const ok = async (...args: string[]) => {
    const result = await forge(app, [...args, '--json']);
    assert.equal(result.code, 0, `${args.join(' ')}\n${result.out}\n${result.err}`);
    return result.json.data;
  };
  const created = await forge(dir, ['create', 'app', '-b', 'minimal-service', '--with', 'backup', '--git']);
  assert.equal(created.code, 0, created.err);
  const lock = readFileSync(join(app, 'package-lock.json'), 'utf8');
  assert.doesNotMatch(lock, /registry\.npmjs\.org\/@forge-foundation/, 'FORGE packages never come from a registry');

  // Port 0, so that the test does not depend on what else runs here.
  writeFileSync(join(app, 'config/local.json'), JSON.stringify({ schemaVersion: 1, http: { port: 0 }, logging: { level: 'warn' } }));
  assert.equal((await ok('doctor')).project.checks.every((item: { status: string }) => item.status !== 'fail'), true);
  const facts = (await ok('inspect')).application;
  assert.equal(facts.settings.find((item: { path: string }) => item.path === 'http.port').source, 'config/local.json');
  assert.equal((await forge(app, ['backup'])).code, EXIT.failure, 'there is no database yet');

  const start = async () => {
    const child = new ManagedProcess({
      command: process.execPath, args: ['src/main.ts'], cwd: app, env: safeEnvironment(), ipc: true, readyTimeoutMs: 20_000,
      ready: async () => {
        const url = (readInstanceInfo(facts.lock) as { url?: string; state?: string } | undefined);
        return url?.state === 'running' && url.url !== undefined && (await fetch(`${url.url}/readyz`)).ok;
      },
    });
    onCleanup(t, () => child.stop());
    await child.start();
    return child;
  };
  const child = await start();
  assert.equal((await forge(app, ['restore', 'latest'])).code, EXIT.failure);
  const backup = await ok('backup', '--label', 'first');
  assert.ok(existsSync(backup.path));
  assert.equal((await forge(app, ['restore', 'latest', '--replace', '--yes'])).code, EXIT.conflict, 'refused while the application runs');
  await child.stop();
  assert.equal((await forge(app, ['restore', 'latest'])).code, EXIT.conflict, 'never replaces without being told');
  assert.equal((await forge(app, ['restore', 'latest', '--replace'])).code, EXIT.usage, 'and asks for confirmation');
  const restored = await ok('restore', 'latest', '--replace', '--yes');
  assert.ok(existsSync(restored.previous));
  assert.equal((await ok('backup', '--list')).length, 1);
  await ok('backup', '--verify', backup.path);
  await (await start()).stop();

  await ok('add', 'jobs', '--yes');
  await ok('build');
  const testRun = await forge(app, ['test', '--json', '--', '--test-name-pattern=health']);
  assert.equal(testRun.code, 0, testRun.out);

  const notReady = await forge(app, ['release', '--json']);
  assert.equal(notReady.code, EXIT.checksFailed);
  const git = (...args: string[]) => run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: app });
  await git('add', '-A');
  assert.equal((await git('commit', '-qm', 'First version')).code, 0);
  assert.equal((await git('ls-files', 'config/local.json', 'data')).stdout, '', 'local settings and data are ignored');
  const report = await forge(app, ['release', '--prepare', '--json']);
  // Without a connection the vulnerability check fails, and rightly so.
  const failed = (report.json.data.checks as Array<{ id: string; status: string; message: string }>).filter((item) => item.status === 'fail');
  if (failed.some((item) => item.id === 'audit' && /no result/.test(item.message))) return t.diagnostic('npm audit was not reachable, so --prepare was not tested');
  assert.deepEqual(failed, []);
  assert.ok(existsSync(join(app, 'release/app-0.1.0.tar.gz')));
  assert.equal((await git('status', '--porcelain')).stdout, '', 'preparing leaves the tree clean');
  assert.equal((await git('tag')).stdout, '', 'nothing was tagged');
});
