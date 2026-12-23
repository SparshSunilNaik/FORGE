import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { ManagedProcess, acquireInstanceLock, findPort, isLocked, readInstanceInfo, safeEnvironment } from '@forge-foundation/lifecycle';
import { tempDir, waitFor } from '@forge-foundation/testing';

const node = (code: string, args: string[] = []) => ({ command: process.execPath, args: ['--input-type=module', '-e', code, ...args], cwd: import.meta.dirname });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a second instance is refused; release and re-acquire works', (t) => {
  const path = join(tempDir(t), 'app.lock');
  assert.equal(isLocked(path), false);
  const lock = acquireInstanceLock(path, { app: 'x' });
  assert.equal(isLocked(path), true);
  assert.throws(() => acquireInstanceLock(path), (error: { code: string; message: string }) => error.code === 'ALREADY_RUNNING' && error.message.includes(String(process.pid)));
  lock.update({ url: 'http://127.0.0.1:1' });
  assert.equal(readInstanceInfo(path)?.['url'], 'http://127.0.0.1:1');
  lock.release();
  lock.release();
  assert.equal(isLocked(path), false);
  const again = acquireInstanceLock(path);
  assert.equal(again.previousCrash, undefined);
  again.release();
});

test('a killed holder leaves no stale lock, and the crash is reported', async (t) => {
  const path = join(tempDir(t), 'app.lock');
  const { command, args, cwd } = node(`import { acquireInstanceLock } from '@forge-foundation/lifecycle'; acquireInstanceLock(${JSON.stringify(path)}); console.log('held'); setInterval(() => {}, 1000);`);
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  await once(child.stdout, 'data');
  assert.throws(() => acquireInstanceLock(path), { code: 'ALREADY_RUNNING' });
  child.kill('SIGKILL');
  await once(child, 'exit');
  const lock = await waitFor(() => { try { return acquireInstanceLock(path); } catch { return undefined; } });
  assert.equal(lock.previousCrash?.pid, child.pid);
  lock.release();
});

test('findPort skips a taken port', async (t) => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => void server.close());
  const { port } = server.address() as { port: number };
  assert.notEqual(await findPort(port), port);
  await assert.rejects(findPort(port, { attempts: 1 }), { code: 'NO_FREE_PORT' });
});

test('children get a minimal environment', () => {
  process.env['FORGE_TEST_SECRET'] = 'x';
  const env = safeEnvironment({ ADDED: '1' });
  delete process.env['FORGE_TEST_SECRET'];
  assert.equal(env['FORGE_TEST_SECRET'], undefined);
  assert.equal(env['ADDED'], '1');
});

test('a child is awaited until ready and stopped gracefully over IPC', async (t) => {
  const marker = join(tempDir(t), 'stopped');
  const child = new ManagedProcess({
    ...node(`import { writeFileSync } from 'node:fs';
      process.on('message', (m) => { if (m === 'forge:shutdown') { writeFileSync(${JSON.stringify(marker)}, 'clean'); process.exit(0); } });
      setTimeout(() => console.log('up'), 50);`),
    ipc: true,
    ready: async () => child.outputTail.includes('up'),
  });
  await child.start();
  assert.ok(child.running);
  await child.stop();
  assert.ok(!child.running);
  assert.equal(readFileSync(marker, 'utf8'), 'clean');
});

test('a stubborn child and its own children are killed', async (t) => {
  const file = join(tempDir(t), 'pid');
  const child = new ManagedProcess({
    ...node(`import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
      process.on('SIGTERM', () => {}); process.on('message', () => {});
      const inner = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      writeFileSync(${JSON.stringify(file)}, String(inner.pid)); setInterval(() => {}, 1000);`),
    ipc: true, stopTimeoutMs: 200, ready: async () => existsSync(file) && readFileSync(file, 'utf8') !== '',
  });
  await child.start();
  const inner = Number(readFileSync(file, 'utf8'));
  assert.ok(alive(inner));
  await child.stop();
  await waitFor(() => !alive(inner), { what: 'the grandchild to end' });
});

test('failures to start are explained', async () => {
  await assert.rejects(new ManagedProcess({ command: 'forge-no-such-program' }).start(), { code: 'CHILD_SPAWN_FAILED' });
  const dies = new ManagedProcess({ ...node('console.error("bad config"); process.exit(3)'), ready: async () => false });
  await assert.rejects(dies.start(), (error: { code: string; details: { output: string } }) => error.code === 'CHILD_EXITED' && error.details.output.includes('bad config'));
  const never = new ManagedProcess({ ...node('setInterval(() => {}, 1000)'), ready: async () => false, readyTimeoutMs: 200 });
  await assert.rejects(never.start(), { code: 'CHILD_NOT_READY' });
  assert.ok(!never.running);
});

test('a crashing child restarts a limited number of times', async (t) => {
  const log = join(tempDir(t), 'log');
  writeFileSync(log, '');
  const child = new ManagedProcess({ ...node(`import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(log)}, 'x'); process.exit(1);`), restart: { maxRestarts: 2, baseDelayMs: 1 } });
  await child.start();
  await waitFor(() => readFileSync(log, 'utf8') === 'xxx');
  assert.equal(child.restarts, 2);
});

const APP = `import { createApp, defineCapability, capabilityKey } from '@forge-foundation/core'; import { runMain } from '@forge-foundation/lifecycle';
  const part = defineCapability({ key: capabilityKey('p'), version: '1.0.0', setup: () => { if (process.argv.includes('fail')) throw new Error('nope'); return 1; }, stop: async () => { if (process.argv.includes('hang')) await new Promise(() => {}); console.log('stopped cleanly'); } });
  setInterval(() => {}, 1000);
  await runMain(createApp({ name: 'demo', version: '1.0.0', capabilities: [part] }), { shutdownTimeoutMs: 300, onReady: () => console.log('ready') });
  if (process.argv.includes('throw')) setTimeout(() => { throw new Error('late'); }, 1);`;

async function runApp(arg: string, act?: (child: ReturnType<typeof spawn>) => void) {
  const { command, args, cwd } = node(APP, [arg]);
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '';
  child.stdout!.on('data', (chunk) => {
    output += chunk;
    if (String(chunk).includes('ready')) act?.(child);
  });
  child.stderr!.on('data', (chunk) => (output += chunk));
  const [code] = await once(child, 'exit');
  return { code: code as number | null, output };
}

test('runMain: clean stop on request, exit codes for failures', { timeout: 20_000 }, async () => {
  const [asked, failed, thrown, hung] = await Promise.all([
    runApp('ok', (child) => child.send('forge:shutdown')),
    runApp('fail'),
    runApp('throw'),
    runApp('hang', (child) => child.send('forge:shutdown')),
  ]);
  assert.deepEqual([asked.code, asked.output.includes('stopped cleanly')], [0, true]);
  assert.equal(failed.code, 1);
  assert.match(failed.output, /demo could not start/);
  assert.deepEqual([thrown.code, thrown.output.includes('stopped cleanly')], [1, true]);
  assert.equal(hung.code, 1);
});

test('runMain stops cleanly on SIGTERM', { skip: process.platform === 'win32' && 'Windows has no SIGTERM' }, async () => {
  const { code, output } = await runApp('ok', (child) => child.kill('SIGTERM'));
  assert.deepEqual([code, output.includes('stopped cleanly')], [0, true]);
});
