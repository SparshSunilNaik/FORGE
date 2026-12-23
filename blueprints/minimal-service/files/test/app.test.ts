import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Http } from '@forge-foundation/http';
import { onCleanup, tempDir } from '@forge-foundation/testing';
import { buildApp } from '../src/app.ts';
import { loadSettings } from '../src/forge/index.ts';

async function start(t: TestContext) {
  const settings = loadSettings({ app: { dataDir: tempDir(t) }, http: { port: 0 }, logging: { level: 'error' } }).value;
  const app = buildApp(settings);
  await app.start();
  onCleanup(t, () => app.stop());
  return { app, settings, url: app.get(Http).url };
}

test('answers, and reports health and readiness', async (t) => {
  const { url } = await start(t);
  const info = (await (await fetch(url)).json()) as { name: string };
  assert.equal(info.name, '__FORGE_NAME__');
  assert.equal((await fetch(`${url}/healthz`)).status, 200);
  assert.equal(((await (await fetch(`${url}/readyz`)).json()) as { ready: boolean }).ready, true);
  assert.equal((await fetch(`${url}/missing`)).status, 404);
});

test('stops cleanly and frees its port and lock', async (t) => {
  const { app, settings, url } = await start(t);
  await assert.rejects(buildApp(settings).start(), /already running/);
  await app.stop();
  await assert.rejects(fetch(url));
  const again = buildApp(settings);
  await again.start();
  await again.stop();
});

test('wrong settings are refused with the name of the setting', () => {
  assert.throws(() => loadSettings({ http: { port: 'high' } }), /http\.port/);
  assert.throws(() => loadSettings({ htpp: {} }), /htpp/);
});
