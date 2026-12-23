import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { test } from 'node:test';
import {
  ForgeError, Secret, canonicalJson, capabilityKey, compareVersions, createApp, currentContext, defineCapability, redact, redactString,
  runWithContext, satisfies, sleep, toSafeError, withTimeout, EventBus, type Capability,
} from '@forge-foundation/core';

const cap = (id: string, log: string[], extra: Partial<Capability<string>> = {}): Capability<string> =>
  defineCapability({
    key: capabilityKey<string>(id), version: '1.2.0',
    setup: () => (log.push(`setup ${id}`), id),
    start: () => void log.push(`start ${id}`),
    stop: () => void log.push(`stop ${id}`),
    ...extra,
  });

test('capabilities start in dependency order and stop in reverse', async () => {
  const log: string[] = [];
  const a = capabilityKey<string>('a');
  const b = capabilityKey<string>('b');
  const app = createApp({ name: 't', version: '1.0.0', capabilities: [cap('c', log, { requires: [b] }), cap('b', log, { requires: [a] }), cap('a', log)] });
  await app.start();
  assert.equal(app.state, 'ready');
  await app.stop();
  assert.deepEqual(log, ['setup a', 'start a', 'setup b', 'start b', 'setup c', 'start c', 'stop c', 'stop b', 'stop a']);
  assert.equal(app.state, 'stopped');
});

test('a failed start unwinds what had started, including the failing capability', async () => {
  const log: string[] = [];
  const app = createApp({
    name: 't', version: '1.0.0',
    capabilities: [cap('a', log), cap('b', log, { start: () => { throw new ForgeError('BOOM', 'no', { hint: 'try this' }); } }), cap('c', log)],
  });
  await assert.rejects(app.start(), (error: ForgeError) => error.code === 'START_FAILED' && error.hint === 'try this');
  assert.deepEqual(log, ['setup a', 'start a', 'setup b', 'stop b', 'stop a']);
  assert.equal(app.state, 'failed');
  await app.stop();
});

test('missing, duplicate, cyclic and incompatible capabilities are refused before anything starts', () => {
  const log: string[] = [];
  const make = (...capabilities: Capability<string>[]) => () => createApp({ name: 't', version: '1.0.0', capabilities });
  const [a, b] = [capabilityKey<string>('a'), capabilityKey<string>('b')];
  assert.throws(make(cap('a', log, { requires: [b] })), { code: 'CAPABILITY_MISSING' });
  assert.throws(make(cap('a', log), cap('a', log)), { code: 'CAPABILITY_DUPLICATE' });
  assert.throws(make(cap('a', log, { requires: [b] }), cap('b', log, { requires: [a] })), { code: 'CAPABILITY_CYCLE' });
  assert.throws(make(cap('a', log), cap('b', log, { requires: [{ key: a, range: '^2.0.0' }] })), { code: 'CAPABILITY_INCOMPATIBLE' });
  assert.deepEqual(log, []);
});

test('stop during start waits, then stops everything; a hung stop is reported', async () => {
  const log: string[] = [];
  const app = createApp({ name: 't', version: '1.0.0', capabilities: [cap('slow', log, { setup: async () => (await sleep(30), 'x') }), cap('late', log)] });
  const starting = app.start();
  await sleep(5);
  const stopping = app.stop('signal');
  await assert.rejects(starting);
  await stopping;
  assert.ok(log.includes('stop slow'));
  assert.ok(!log.includes('start late'));

  const hung = createApp({ name: 't', version: '1.0.0', stopTimeoutMs: 20, capabilities: [cap('a', log), cap('h', log, { stop: () => new Promise(() => {}) })] });
  await hung.start();
  log.length = 0;
  await assert.rejects(hung.stop(), { code: 'STOP_FAILED' });
  assert.deepEqual(log, ['stop a'], 'others still stop');
});

test('health reports the worst check and survives a check that throws', async () => {
  const app = createApp({
    name: 't', version: '1.0.0', healthTimeoutMs: 20,
    capabilities: [
      cap('ok', [], { health: () => ({ status: 'ok' }) }),
      cap('bad', [], { health: () => { throw new Error('password=hunter2'); } }),
      cap('hang', [], { health: () => new Promise(() => {}) }),
    ],
  });
  await app.start();
  const report = await app.health();
  assert.equal(report.status, 'failed');
  assert.equal(report.checks['ok']!.status, 'ok');
  assert.equal(report.checks['hang']!.status, 'failed');
  assert.ok(!JSON.stringify(report).includes('hunter2'));
  await app.stop();
});

test('secrets do not appear in strings, JSON, inspection or redacted output', () => {
  const secret = new Secret('hunter2-value');
  const shown = [String(secret), JSON.stringify({ secret }), inspect({ secret }), `${secret}`, JSON.stringify(redact({ nested: [secret] }))].join('|');
  assert.ok(!shown.includes('hunter2'));
  assert.equal(secret.reveal(), 'hunter2-value');
});

test('redaction covers key names, known token shapes and URLs, and keeps ordinary data', () => {
  const out = redact({
    apiKey: 'a', access_token: 'b', Authorization: 'c', 'set-cookie': 'd', tokens: 12, tokenizer: 'bpe', author: 'x', monkey: 'y',
    text: 'use sk-abcdefghijklmnopqrstuv and Bearer abcdefghijkl and postgres://u:pw@host/db and ghp_abcdefghijklmnopqrstuvwxyz',
    big: 10n, when: new Date(0), bytes: new Uint8Array(3), error: new Error('Bearer abcdefghijklmn'),
  }) as Record<string, unknown>;
  for (const key of ['apiKey', 'access_token', 'Authorization', 'set-cookie']) assert.equal(out[key], '[redacted]', key);
  assert.deepEqual([out['tokenizer'], out['author'], out['monkey']], ['bpe', 'x', 'y']);
  const text = JSON.stringify(out);
  for (const leak of ['sk-abc', 'abcdefghijkl', ':pw@', 'ghp_']) assert.ok(!text.includes(leak), leak);
  const loop: Record<string, unknown> = {};
  loop['self'] = loop;
  assert.deepEqual(redact(loop), { self: '[circular]' });
});

test('unknown errors lose their message at a trust boundary', () => {
  assert.equal(toSafeError(new Error('SELECT * FROM /Users/x')).message, 'An internal error occurred.');
  assert.equal(toSafeError(new ForgeError('X', 'fine')).message, 'fine');
});

test('canonical JSON ignores key order and refuses values JSON would change', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] }), canonicalJson({ a: [{ c: 2, d: 1 }], b: 1 }));
  assert.notEqual(canonicalJson({ a: [1, 2] }), canonicalJson({ a: [2, 1] }));
  for (const bad of [NaN, Infinity, () => 1, 1n, new Date(), new Map(), [undefined]]) assert.throws(() => canonicalJson({ bad }), { code: 'NOT_JSON' });
});

test('version ranges', () => {
  const yes: Array<[string, string]> = [['1.2.3', '^1.0.0'], ['0.9.4', '^0.9.0'], ['0.0.3', '^0.0.3'], ['1.2.9', '~1.2.0'], ['1.5.0', '>=1.0.0 <2.0.0'], ['9.9.9', '*'], ['1.0.0-rc.1', '1.0.0-rc.1']];
  const no: Array<[string, string]> = [['2.0.0', '^1.0.0'], ['0.10.0', '^0.9.0'], ['0.0.4', '^0.0.3'], ['1.3.0', '~1.2.0'], ['2.0.0-rc.1', '^1.0.0'], ['1.0.0-rc.1', '^1.0.0']];
  for (const [v, r] of yes) assert.ok(satisfies(v, r), `${v} ${r}`);
  for (const [v, r] of no) assert.ok(!satisfies(v, r), `${v} ${r}`);
  assert.throws(() => satisfies('1.0.0', '1.x || 2.x'), { code: 'VERSION_INVALID' });
  assert.deepEqual(['1.0.0', '1.0.0-rc.10', '1.0.0-rc.9', '1.0.0-alpha'].sort(compareVersions), ['1.0.0-alpha', '1.0.0-rc.9', '1.0.0-rc.10', '1.0.0']);
});

test('withTimeout aborts the work and prefers the caller’s cancellation', async () => {
  let aborted = false;
  await assert.rejects(withTimeout(10, (signal) => new Promise(() => signal.addEventListener('abort', () => (aborted = true)))), { code: 'TIMEOUT' });
  assert.ok(aborted);
  const controller = new AbortController();
  const work = withTimeout(1000, () => new Promise(() => {}), { signal: controller.signal });
  controller.abort();
  await assert.rejects(work, { code: 'CANCELLED' });
});

test('context follows async work, and a broken listener is contained', async () => {
  const errors: unknown[] = [];
  const bus = new EventBus<{ hi: number }>({ onError: (error) => errors.push(error) });
  const seen: string[] = [];
  bus.on('hi', () => { throw new Error('bad listener'); });
  bus.on('hi', async () => { throw new Error('bad async listener'); });
  bus.on('*', (event) => void seen.push(`${event.type}:${event.correlationId}`));
  await runWithContext({ correlationId: 'cor_x' }, async () => {
    await sleep(1);
    assert.equal(currentContext()?.correlationId, 'cor_x');
    bus.emit('hi', 1);
  });
  await sleep(1);
  assert.deepEqual(seen, ['hi:cor_x']);
  assert.equal(errors.length, 2);
});

test('redaction leaves nothing out silently and stays fast on hostile text', () => {
  const many = redact(Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`k${i}`, i]))) as Record<string, unknown>;
  assert.equal(many['…'], '5 more');
  assert.ok(Object.hasOwn(redact(JSON.parse('{"__proto__": {"x": 1}}')) as object, '__proto__'));
  assert.match(redact('x'.repeat(50_000)) as string, /… \(50000 chars\)$/);
  const started = performance.now();
  for (const piece of ['a-', 'eyJ-', '-----BEGIN ', 'Bearer ', 'a://a:', 'sk-', 'fgt_a_']) redactString(piece.repeat(Math.ceil(200_000 / piece.length)));
  const took = performance.now() - started;
  assert.ok(took < 5_000, `took ${took} ms`);
});
