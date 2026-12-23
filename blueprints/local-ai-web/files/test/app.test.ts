import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Local } from '@forge-foundation/auth';
import { Backups, restoreBackup } from '@forge-foundation/backup';
import { ForgeError } from '@forge-foundation/core';
import { Http } from '@forge-foundation/http';
import { FixtureProvider, modelsCapability, type FixtureScript } from '@forge-foundation/models';
import { Storage } from '@forge-foundation/storage';
import { onCleanup, tempDir, waitFor } from '@forge-foundation/testing';
import { buildApp } from '../src/app.ts';
import type { ChatUpdate, Message } from '../src/chat.ts';
import { loadSettings } from '../src/forge/index.ts';

/** The real application, with a scripted model in place of Ollama. */
async function start(t: TestContext, script: FixtureScript, options: { dataDir?: string; delayMs?: number } = {}) {
  const dataDir = options.dataDir ?? tempDir(t);
  const settings = loadSettings({ app: { dataDir }, http: { port: 0 }, logging: { level: 'error' }, models: { model: 'fixture' } }).value;
  const provider = new FixtureProvider(script, options.delayMs === undefined ? {} : { delayMs: options.delayMs });
  const app = buildApp(settings, { models: modelsCapability({ provider }) });
  await app.start();
  onCleanup(t, () => app.stop());
  const { url } = app.get(Http);
  const opened = await fetch(app.get(Local).launchUrl(url), { redirect: 'manual' });
  assert.equal(opened.headers.get('set-cookie'), null, 'browsers would send a cookie to every port of this computer');
  const key = opened.headers.get('location')!.split('#key=')[1]!;
  const call = (path: string, method = 'GET', body?: unknown, signal?: AbortSignal) =>
    fetch(url + path, {
      method, headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}),
    });
  const create = async () => ((await (await call('/api/conversations', 'POST')).json()) as { id: string }).id;
  const read = async (id: string) => ((await (await call(`/api/conversations/${id}`)).json()) as { title: string; messages: Message[] });
  const ask = async (id: string, content: string) => {
    const response = await call(`/api/conversations/${id}/messages`, 'POST', { content });
    assert.equal(response.status, 200);
    return (await response.text()).split('\n\n').filter(Boolean).map((block) => JSON.parse(block.split('data: ')[1]!) as ChatUpdate);
  };
  return { app, url, key, provider, dataDir, call, create, read, ask };
}

test('an answer streams, is saved, and informs the next one', async (t) => {
  const { create, ask, read, provider, call } = await start(t, [{ text: 'Hello there friend' }, { text: 'Again' }]);
  const id = await create();
  const updates = await ask(id, 'Hi');
  assert.deepEqual(updates.map((update) => update.type), ['start', 'text', 'text', 'text', 'end']);
  await ask(id, 'More');
  assert.deepEqual(provider.requests[1]!.messages.slice(1).map((message) => message.content), ['Hi', 'Hello there friend', 'More']);
  const { title, messages } = await read(id);
  assert.equal(title, 'Hi');
  assert.deepEqual(messages.map((message) => [message.role, message.status]), [['user', 'complete'], ['assistant', 'complete'], ['user', 'complete'], ['assistant', 'complete']]);
  assert.match(await (await call('/metrics')).text(), /chat_answers_total\{status="complete"\} 2/);
});

test('the page learns which models there are, and which one the settings name', async (t) => {
  const { call } = await start(t, []);
  const { models, preferred } = (await (await call('/api/models')).json()) as { models: Array<{ id: string }>; preferred: string };
  assert.ok(models.length > 0);
  assert.equal(preferred, 'fixture');
});

test('conversations survive a restart, and a backup restores them', async (t) => {
  const first = await start(t, [{ text: 'Kept' }]);
  const id = await first.create();
  await first.ask(id, 'Remember');
  const backup = await first.app.get(Backups).create();
  await first.app.stop();
  const second = await start(t, [], { dataDir: first.dataDir });
  assert.equal((await second.read(id)).messages[1]!.content, 'Kept');
  const elsewhere = tempDir(t);
  await restoreBackup({ backup: backup.path, destination: `${elsewhere}/app.db` });
  const third = await start(t, [], { dataDir: elsewhere });
  assert.equal((await third.read(id)).messages[1]!.content, 'Kept');
});

test('stopping keeps the part that arrived', async (t) => {
  const { create, call, read } = await start(t, [{ text: 'one two three four five six seven eight' }], { delayMs: 20 });
  const id = await create();
  const controller = new AbortController();
  const response = await call(`/api/conversations/${id}/messages`, 'POST', { content: 'Count' }, controller.signal);
  const reader = response.body!.getReader();
  let seen = '';
  while (!seen.includes('two')) {
    const { value, done } = await reader.read();
    assert.equal(done, false, `the stream ended early: ${seen}`);
    seen += new TextDecoder().decode(value);
  }
  controller.abort();
  const stopped = await waitFor(async () => (await read(id)).messages.find((message) => message.status === 'stopped'));
  assert.match(stopped.content, /^one two/);
  assert.doesNotMatch(stopped.content, /eight/);
});

test('a model failure is shown and saved, and the conversation can continue', async (t) => {
  const { create, ask, read } = await start(t, [{ error: new ForgeError('MODEL_UNREACHABLE', 'Cannot reach the model.', { category: 'unavailable' }) }, { text: 'Back' }]);
  const id = await create();
  const last = (await ask(id, 'Hi')).at(-1)!;
  assert.ok(last.type === 'end' && last.answer.status === 'failed' && last.answer.error === 'Cannot reach the model.');
  await ask(id, 'Hi again');
  assert.equal((await read(id)).messages.at(-1)!.content, 'Back');
});

test('an answer cut off by a crash is marked as interrupted', async (t) => {
  const first = await start(t, []);
  const id = await first.create();
  first.app.get(Storage).run("INSERT INTO messages (id, conversation_id, role, content, status, created_at) VALUES ('m', ?, 'assistant', 'par', 'streaming', 0)", [id]);
  await first.app.stop();
  const second = await start(t, [], { dataDir: first.dataDir });
  assert.equal((await second.read(id)).messages[0]!.status, 'interrupted');
});

test('only the person with the link gets in', async (t) => {
  const { app, url, key } = await start(t, []);
  assert.equal((await fetch(`${url}/api/conversations`)).status, 401);
  assert.equal((await fetch(`${url}/open?access=guess`)).status, 403);
  const create = (headers: Record<string, string>) => fetch(`${url}/api/conversations`, { method: 'POST', headers });
  assert.equal((await create({ cookie: `${app.get(Local).cookieName}=${key}` })).status, 401, 'a cookie authorizes nothing');
  assert.equal((await create({ cookie: app.get(Local).redeem(new URL(app.get(Local).launchUrl(url)).searchParams.get('access')!)! })).status, 401, 'nor does one from an earlier version');
  assert.equal((await create({ authorization: `Bearer ${key}`, origin: 'http://127.0.0.1:9' })).status, 403, 'a page of another server');
  assert.equal((await create({ authorization: `Bearer ${key}` })).status, 201);
  assert.equal((await fetch(`${url}/`)).status, 200, 'the page itself has nothing private');
});

test('input is checked', async (t) => {
  const { call, create } = await start(t, []);
  const id = await create();
  assert.equal((await call(`/api/conversations/${id}/messages`, 'POST', { content: '   ' })).status, 400);
  assert.equal((await call('/api/conversations/none/messages', 'POST', { content: 'x' })).status, 404);
  assert.equal((await call(`/api/conversations/${id}`, 'PATCH', { title: 'Better' })).status, 204);
  assert.equal((await call(`/api/conversations/${id}`, 'DELETE')).status, 204);
  assert.equal((await call(`/api/conversations/${id}`)).status, 404);
});
