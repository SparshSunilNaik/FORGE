import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig, resolveSecret, secretReference } from '@forge-foundation/config';
import { tempDir } from '@forge-foundation/testing';
import { z } from 'zod';

const schema = z.strictObject({
  http: z.strictObject({ host: z.string().default('127.0.0.1'), port: z.number().int().default(3000) }).prefault({}),
  model: z.strictObject({ name: z.string().default('m'), tags: z.array(z.string()).default([]), apiKey: secretReference().optional() }).prefault({}),
  debug: z.boolean().default(false),
});

function file(t: TestContext, content: unknown, name = 'config.json'): string {
  const path = join(tempDir(t), name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

test('precedence: defaults, files in order, environment, arguments', (t) => {
  const config = loadConfig({
    schema,
    defaults: { http: { port: 1 }, debug: true },
    files: [
      { name: 'project', path: file(t, { http: { port: 2 }, model: { name: 'project', tags: ['a', 'b'] } }) },
      { name: 'local', path: file(t, { http: { port: 3 }, model: { tags: ['c'] } }) },
      { name: 'missing', path: '/nonexistent/x.json', optional: true },
    ],
    env: { prefix: 'APP_', source: { APP_HTTP__PORT: '4', APP_MODEL__NAME: '123', OTHER: 'x' } },
    overrides: { http: { host: 'localhost' } },
  });
  assert.deepEqual(config.value, { http: { host: 'localhost', port: 4 }, model: { name: '123', tags: ['c'] }, debug: true });
  const sources = Object.fromEntries(config.explain().map((s) => [s.path, s.source]));
  assert.deepEqual(sources, { debug: 'defaults', 'http.host': 'arguments', 'http.port': 'environment', 'model.name': 'environment', 'model.tags': 'local' });
});

test('errors name the setting and its source, never the value', (t) => {
  const path = file(t, { http: { port: 'sk-secretsecretsecretsecret' }, extra: 1 });
  assert.throws(() => loadConfig({ schema, files: [{ name: 'project', path }] }), (error: Error) => {
    assert.match(error.message, /http\.port.*from project/);
    assert.match(error.message, /extra/);
    assert.ok(!error.message.includes('sk-secret'));
    return true;
  });
  assert.throws(() => loadConfig({ schema, files: [{ name: 'p', path: file(t, '{"a": sk-leak') }] }), (error: Error) => !error.message.includes('sk-leak'));
  assert.throws(() => loadConfig({ schema, files: [{ name: 'p', path: '/nonexistent.json' }] }), { code: 'CONFIG_UNREADABLE' });
});

test('a mistyped environment variable is an error, not a silent default', () => {
  assert.throws(() => loadConfig({ schema, env: { prefix: 'APP_', source: { APP_HTTP__PROT: '1' } } }), { code: 'CONFIG_UNKNOWN_VARIABLE' });
  assert.throws(() => loadConfig({ schema, env: { prefix: 'APP_', source: { APP_HTTP__PORT: 'abc' } } }), { code: 'CONFIG_INVALID' });
});

test('prototype pollution keys are refused', (t) => {
  const path = file(t, '{"__proto__": {"polluted": true}}');
  assert.throws(() => loadConfig({ schema, files: [{ name: 'p', path }] }), { code: 'CONFIG_INVALID' });
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
});

test('old files are migrated in memory and newer ones are refused', (t) => {
  const options = { schema, schemaVersion: 2, migrations: { 1: ({ port, ...rest }: Record<string, unknown>) => ({ ...rest, http: { port } }) } };
  assert.equal(loadConfig({ ...options, files: [{ name: 'p', path: file(t, { port: 9 }) }] }).value.http.port, 9);
  assert.equal(loadConfig({ ...options, files: [{ name: 'p', path: file(t, { schemaVersion: 2, http: { port: 8 } }) }] }).value.http.port, 8);
  assert.throws(() => loadConfig({ ...options, files: [{ name: 'p', path: file(t, { schemaVersion: 3 }) }] }), { code: 'CONFIG_TOO_NEW' });
});

test('literal secrets are refused in configuration, and references resolve', async (t) => {
  assert.throws(() => loadConfig({ schema, overrides: { model: { apiKey: 'sk-literal' } } }), { code: 'CONFIG_INVALID' });
  assert.equal((await resolveSecret('env:K', { env: { K: 'v' } })).reveal(), 'v');
  await assert.rejects(resolveSecret('env:K', { env: {} }), { code: 'SECRET_UNAVAILABLE' });
  await assert.rejects(resolveSecret('sk-pasted-by-mistake'), (error: Error) => !error.message.includes('pasted'));
  const path = file(t, 'from-file\n', 'secret.txt');
  chmodSync(path, 0o600);
  assert.equal((await resolveSecret(`file:${path}`)).reveal(), 'from-file');
  if (process.platform !== 'win32') {
    chmodSync(path, 0o644);
    await assert.rejects(resolveSecret(`file:${path}`), /other users can read/);
  }
});

test('keychain references use the system tool and never put a value on a command line', async () => {
  const calls: Array<[string, string[]]> = [];
  const runner = async (command: string, args: string[]) => (calls.push([command, args]), 'stored\n');
  assert.equal((await resolveSecret('keychain:svc/me', { platform: 'darwin', runner })).reveal(), 'stored');
  assert.equal((await resolveSecret('keychain:svc/me', { platform: 'linux', runner })).reveal(), 'stored');
  assert.deepEqual(calls, [
    ['/usr/bin/security', ['find-generic-password', '-s', 'svc', '-a', 'me', '-w']],
    ['secret-tool', ['lookup', 'service', 'svc', 'account', 'me']],
  ]);
  await assert.rejects(resolveSecret('keychain:svc', { platform: 'win32', runner }), /not supported on win32/);
  await assert.rejects(resolveSecret('keychain:svc', { platform: 'darwin', runner: async () => { throw new Error('denied'); } }), { code: 'SECRET_UNAVAILABLE' });
});
