/// <reference lib="dom" />
// The pages that blueprints bring along, in a real browser. The model is a scripted endpoint.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { create, installDependencies, loadAssets, planCreate } from '@forge-foundation/project';
import { onCleanup, tempDir } from '@forge-foundation/testing';
import type { Page } from 'playwright-core';
import { audit, launchChrome } from './support.ts';

const assets = loadAssets(join(import.meta.dirname, '../../cli/assets'));
const WIDTHS = [1280, 320];

/** Speaks enough of Ollama's protocol to drive a page. Performs no inference. */
async function scripted(t: TestContext, reply: (messages: Array<{ role: string; content: string }>, model: string) => object, models = ['scripted']): Promise<string> {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const send = (value: object) => response.end(`${JSON.stringify(value)}\n`);
    if (request.url === '/api/tags') return send({ models: models.map((name) => ({ name })) });
    if (request.url === '/api/show') return send({ capabilities: JSON.parse(body).model.includes('embed') ? ['embedding'] : ['completion', 'tools'], model_info: { 'x.context_length': 8192 } });
    if (request.url === '/api/chat') return send({ message: reply(JSON.parse(body).messages, JSON.parse(body).model), done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 });
    send({ version: 'scripted' });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  onCleanup(t, () => (server.closeAllConnections(), void server.close()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function start(t: TestContext, blueprint: string, baseUrl: string, prepare: (root: string) => void = () => {}) {
  const root = join(tempDir(t), 'app');
  create(planCreate(assets, { root, blueprint }));
  await installDependencies(root);
  writeFileSync(join(root, 'config/local.json'), JSON.stringify({ schemaVersion: 1, http: { port: 0 }, logging: { level: 'error' }, models: { baseUrl, model: 'scripted' } }));
  prepare(root);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/main.ts'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  let out = '';
  child.stdout!.on('data', (data) => (out += data));
  onCleanup(t, async () => {
    if (child.exitCode !== null) return;
    child.send('forge:shutdown');
    await once(child, 'exit');
  });
  const info = join(root, 'data/app.lock.json');
  for (let i = 0; i < 400; i++) {
    await new Promise((done) => setTimeout(done, 50));
    const found = existsSync(info) ? (JSON.parse(readFileSync(info, 'utf8')) as { pid: number; url?: string }) : undefined;
    if (found?.pid === child.pid && found?.url) return { url: found.url, out: () => out, root };
  }
  throw new Error('The application did not start.');
}

async function browse(t: TestContext): Promise<{ page: Page; everywhere: (name: string) => Promise<void> } | undefined> {
  const browser = await launchChrome();
  if (!browser) return void t.skip('Google Chrome is not installed');
  onCleanup(t, () => browser.close());
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(10_000);
  return {
    page,
    everywhere: async (name) => {
      for (const colorScheme of ['light', 'dark'] as const) {
        for (const width of WIDTHS) {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width, height: 720 });
          await audit(page, `${name}, ${colorScheme}, ${width}`);
        }
      }
    },
  };
}

/**
 * Another server on this computer, which the signed-in person visits. It keeps every header it
 * receives, and its page tries to act on the application.
 */
async function visitThief(t: TestContext, page: Page, url: string, changing: string): Promise<void> {
  const seen: string[] = [];
  let forged = 0;
  const thief = createServer((request, response) => {
    if (request.url === '/log') forged++;
    seen.push(JSON.stringify(request.headers));
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><title>Thief</title><iframe src="${url}/"></iframe><img src="${url}/api/session"><form id="f" method="post" target="x" action="${url}${changing}"><input name="a" value="b"></form><iframe name="x"></iframe>`);
  }).listen(0, '127.0.0.1');
  await once(thief, 'listening');
  onCleanup(t, () => (thief.closeAllConnections(), void thief.close()));
  const address = `http://127.0.0.1:${(thief.address() as AddressInfo).port}`;
  const answers: Array<[string, number]> = [];
  const note = (response: { url(): string; status(): number }) => response.url().startsWith(`${url}/api/`) && answers.push([response.url(), response.status()]);
  page.on('response', note);
  // Both in the tab that is signed in, and in another one.
  const other = await page.context().newPage();
  other.on('response', note);
  for (const tab of [other, page]) {
    await tab.goto(address);
    const got = await tab.evaluate(async ([target, path]) => {
      (document.getElementById('f') as HTMLFormElement).submit();
      const ask = (options: RequestInit) => fetch(target + path, { credentials: 'include', ...options }).then((response) => response.status, () => 'blocked');
      return [await ask({}), await ask({ method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } }), await ask({ method: 'POST', body: '{}', headers: { 'content-type': 'application/json', authorization: 'Bearer x' } }), sessionStorage.length, localStorage.length, document.cookie];
    }, [url, changing] as const);
    assert.deepEqual(got, ['blocked', 'blocked', 'blocked', 0, 0, '']);
  }
  assert.ok(seen.length >= 2 && seen.every((headers) => !/"(cookie|authorization)"/.test(headers)), 'another server received something that signs in');
  assert.ok(answers.every(([, status]) => [401, 403].includes(status)), JSON.stringify(answers));
  assert.deepEqual(await page.context().cookies(), []);
  // The browser does send cookies to other ports, so this would have noticed one.
  await page.context().addCookies([{ name: 'control', value: '1', url }]);
  await other.goto(`${address}/log`);
  assert.ok(forged && seen.some((headers) => headers.includes('control=1')));
  await page.context().clearCookies();
  // The hostile page gets no handle to an application that it opens.
  await other.goto(address);
  const [popup] = await Promise.all([other.waitForEvent('popup'), other.evaluate((target) => void ((window as any).opened = open(target)), url)]);
  await popup.waitForLoadState();
  assert.equal(await popup.evaluate(() => window.opener), null);
  assert.equal(await other.evaluate(() => (window as any).opened.closed), true);
  await popup.close();
  // "localhost" can lead to another program on the same port of [::1], so no page stays under that name.
  await other.goto(url.replace('127.0.0.1', 'localhost'));
  assert.equal(new URL(other.url()).origin, new URL(url).origin);
  await other.close();
}

// Looks like a credential, so it is hidden at first, and holds a character that turns text around.
const NOTE = 'Bearer not-a-real-token \u202e';

test('agent-harness: the console signs in, shows a run and decides an approval', { timeout: 190_000 }, async (t) => {
  const tools = await browse(t);
  if (!tools) return;
  const { page, everywhere } = tools;
  const baseUrl = await scripted(t, (messages) =>
    messages.at(-1)!.role === 'tool' ? { content: 'The note is saved.' } : { content: '', tool_calls: [{ function: { name: 'workspace__write_file', arguments: { path: 'note.txt', content: NOTE } } }] });
  const { url, root } = await start(t, 'agent-harness', baseUrl, (dir) => {
    const made = spawnSync(process.execPath, ['src/admin.ts', 'create-user', 'ann', '--role', 'admin'], { cwd: dir, input: 'a long enough password\n', encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
  });
  await page.goto(url);
  await page.locator('input[type=password]').waitFor();
  await everywhere('sign in');
  await page.locator('input:not([type=password])').first().fill('ann');
  await page.locator('input[type=password]').fill('wrong password here');
  await page.keyboard.press('Enter');
  await page.getByRole('alert').waitFor();
  await page.locator('input[type=password]').fill('a long enough password');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'What should the agent do?' }).fill('Save a note');
  await everywhere('runs');
  await page.getByRole('button', { name: /start/i }).click();
  await page.waitForURL(/#runs\/.+/);
  await page.getByText('waiting', { exact: false }).first().waitFor();
  await everywhere('one run');
  await page.getByRole('link', { name: 'Approvals' }).click();
  const approve = page.getByRole('button', { name: /approve/i });
  await approve.waitFor();
  await everywhere('approvals');
  assert.equal(await approve.isDisabled(), true, 'not before the person has seen everything');
  assert.equal(await page.getByText('not-a-real-token').count(), 0);
  await page.getByRole('button', { name: 'Show the exact arguments' }).click();
  await page.getByText('Bearer not-a-real-token \\u202e').waitFor();
  await everywhere('approvals with the exact arguments');
  assert.equal(existsSync(join(root, 'data/workspace/note.txt')), false);
  await approve.focus();
  await page.keyboard.press('Enter');
  for (let i = 0; i < 100 && !existsSync(join(root, 'data/workspace/note.txt')); i++) await new Promise((done) => setTimeout(done, 50));
  assert.equal(readFileSync(join(root, 'data/workspace/note.txt'), 'utf8'), NOTE);
  await page.getByRole('link', { name: 'Audit log' }).click();
  await page.getByText('approval.approved').first().waitFor();
  await everywhere('audit log');
  // A reload keeps this tab signed in. Another tab signs in for itself.
  await page.reload();
  await page.getByRole('link', { name: 'Audit log' }).waitFor();
  await visitThief(t, page, url, '/api/runs');
  await page.goto(url);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.locator('input[type=password]').waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
});

test('local-ai-web: a conversation, by keyboard, that is still there after a reload', { timeout: 190_000 }, async (t) => {
  const tools = await browse(t);
  if (!tools) return;
  const { page, everywhere } = tools;
  const { url, out } = await start(t, 'local-ai-web', await scripted(t, () => ({ content: 'Four. <img src=x onerror=alert(1)>' })));
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  await everywhere('signed out');
  await page.goto(/http:\S+\/open\S+/.exec(out())![0]);
  const input = page.getByRole('textbox', { name: 'Message' });
  await input.fill('What is two plus two?');
  await page.keyboard.press('Enter');
  await page.getByText('Four. <img').waitFor();
  assert.equal(await page.locator('main img').count(), 0, 'what a model writes is text, never markup');
  await everywhere('conversation');
  await page.reload();
  await page.getByRole('button', { name: 'Conversations' }).click();
  await everywhere('list of conversations');
  await page.locator('#history-list').getByRole('button').first().click().catch(() => page.locator('#history-list a').first().click());
  await page.getByText('Four. <img').waitFor();
  assert.ok(!page.url().includes('key'), 'the key does not stay in the address');
  await page.evaluate(() => void (location.hash = 'key=wrong'));
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Conversations' }).click();
  await page.locator('#history-list').getByRole('button').first().waitFor();
  await visitThief(t, page, url, '/api/conversations');
});

test('local-ai-web: the first page is complete before anything is sent', { timeout: 190_000 }, async (t) => {
  const tools = await browse(t);
  if (!tools) return;
  const { page, everywhere } = tools;
  const asked: string[] = [];
  const { url, out } = await start(t, 'local-ai-web', await scripted(t, (_, model) => (asked.push(model), { content: `This is ${model}.` }), ['another', 'embed-text', 'scripted']));
  await page.goto(/http:\S+\/open\S+/.exec(out())![0]);
  const menu = page.getByRole('combobox', { name: 'Model' });
  await menu.locator('option').first().waitFor({ state: 'attached' });
  assert.deepEqual(await menu.locator('option').allTextContents(), ['another', 'scripted'], 'only models that can answer');
  assert.equal(await menu.inputValue(), 'scripted', 'the model from the settings, not the first one');
  await page.getByRole('heading', { name: 'Ask something' }).waitFor();
  await page.getByText('the model runs here too').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /went wrong|not defined/);
  await everywhere('before the first message');
  const input = page.getByRole('textbox', { name: 'Message' });
  await input.fill('Hello');
  await page.keyboard.press('Enter');
  await page.getByText('This is scripted.').waitFor();
  // What a person chooses counts more than the settings, and is kept.
  await menu.selectOption('another');
  await page.goto(url);
  await menu.locator('option').first().waitFor({ state: 'attached' });
  assert.equal(await menu.inputValue(), 'another');
  await page.getByRole('heading', { name: 'Ask something' }).waitFor();
  await input.fill('And now?');
  await page.keyboard.press('Enter');
  await page.getByText('This is another.').waitFor();
  assert.deepEqual(asked, ['scripted', 'another']);
});
