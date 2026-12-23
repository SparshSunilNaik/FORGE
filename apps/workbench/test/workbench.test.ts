/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { create, installDependencies, loadAssets, planCreate } from '@forge-foundation/project';
import { onCleanup, tempDir } from '@forge-foundation/testing';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createWorkbench, forgeHome, launchUrl, Registry } from '../dist/index.js';

const assets = loadAssets(join(import.meta.dirname, '../../cli/assets'));
const webDir = join(assets.dir, 'workbench');
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

// One real harness, created and started once. Its model endpoint does not exist, so runs fail, which is real data too.
const work = mkdtempSync(join(tmpdir(), 'forge-workbench-'));
const project = join(work, 'harness');
let harness: ChildProcess;
let harnessUrl = '';
let auditor = '';
let browser: Browser | undefined;

const token = (name: string, role: string) => spawnSync(process.execPath, ['src/admin.ts', 'create-token', name, '--role', role], { cwd: project, encoding: 'utf8' }).stdout.trim();

before(async () => {
  create(planCreate(assets, { root: project, blueprint: 'agent-harness' }));
  await installDependencies(project);
  writeFileSync(join(project, 'config/local.json'), JSON.stringify({ schemaVersion: 1, http: { port: 0 }, logging: { level: 'error' }, models: { baseUrl: 'http://127.0.0.1:9' } }));
  auditor = token('auditor', 'auditor');
  const requester = token('requester', 'requester');
  harness = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/main.ts'], { cwd: project, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const info = join(project, 'data/app.lock.json');
  for (let i = 0; i < 200 && !harnessUrl; i++) {
    await new Promise((done) => setTimeout(done, 50));
    const found = existsSync(info) ? (JSON.parse(readFileSync(info, 'utf8')) as { pid: number; url?: string }) : undefined;
    if (found?.pid === harness.pid) harnessUrl = found?.url ?? '';
  }
  for (const goal of ['Summarise the notes', 'List the files']) {
    const { status } = await fetch(`${harnessUrl}/api/runs`, { method: 'POST', headers: { authorization: `Bearer ${requester}`, 'content-type': 'application/json' }, body: JSON.stringify({ goal, model: 'none' }) });
    assert.equal(status, 202);
  }
  browser = await chromium.launch({ channel: 'chrome' }).catch((error: Error) => {
    // CI has Chrome, so its absence there is a failure and not a reason to skip.
    if (process.env['CI']) throw error;
    return undefined;
  });
});
after(async () => {
  await browser?.close();
  if (harness && harness.exitCode === null) {
    harness.send('forge:shutdown');
    await once(harness, 'exit');
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function open(t: TestContext) {
  const home = tempDir(t);
  const app = createWorkbench({ assets, webDir, home, port: 0 });
  await app.start();
  onCleanup(t, () => app.stop());
  const link = launchUrl(app);
  const base = new URL(link).origin;
  const cookie = (await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!;
  const session = (await (await fetch(`${base}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string };
  const api = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { cookie, 'x-forge-csrf': session.csrfToken, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: (response.status === 204 ? undefined : await response.json()) as any };
  };
  return { app, home, link, base, cookie, api };
}

test('nothing is readable or changeable without the launch link', async (t) => {
  const { base, cookie, home } = await open(t);
  assert.match(base, /^http:\/\/127\.0\.0\.1:/);
  for (const path of ['session', 'catalog', 'environment', 'projects']) assert.equal((await fetch(`${base}/api/${path}`)).status, 401, path);
  const wrong = await fetch(`${base}/open?access=wrong`, { redirect: 'manual' });
  assert.equal(wrong.headers.get('set-cookie'), null);
  const post = (headers: Record<string, string>) => fetch(`${base}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ path: project }) });
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ cookie })).status, 403, 'a cookie alone cannot change anything');
  assert.equal(existsSync(join(home, 'projects.json')), false);
  if (process.platform !== 'win32') assert.equal(statSync(join(home, 'workbench.key')).mode & 0o777, 0o600);
});

test('projects are registered by hand, described from their files, and forgotten without a trace in them', async (t) => {
  const { api, home } = await open(t);
  assert.deepEqual((await api('/api/projects')).body, { projects: [] });
  for (const [path, code] of [['relative/path', 'PATH_NOT_ABSOLUTE'], [join(home, 'gone'), 'PATH_MISSING'], [home, 'NOT_A_PROJECT']]) assert.equal((await api('/api/projects', 'POST', { path })).body.error.code, code);
  const { id } = (await api('/api/projects', 'POST', { path: project })).body;
  assert.equal((await api('/api/projects', 'POST', { path: project })).body.id, id, 'twice is once');
  const file = join(project, 'src/forge/http.ts');
  const original = readFileSync(file);
  onCleanup(t, () => writeFileSync(file, original));
  appendFileSync(file, '// changed\n');
  const [listed] = (await api('/api/projects')).body.projects;
  assert.deepEqual([listed.name, listed.blueprint, listed.changed, listed.interrupted], ['harness', 'agent-harness', ['src/forge/http.ts'], null]);
  const detail = (await api(`/api/projects/${id}`)).body;
  assert.equal(detail.upgrade.state, 'current');
  assert.ok(detail.files.length > 40);
  assert.equal((await api(`/api/projects/${id}`, 'DELETE')).status, 204);
  assert.deepEqual((await api('/api/projects')).body, { projects: [] });
  assert.ok(existsSync(file));
});

test('doctor runs in the background and reports real findings', async (t) => {
  const { api } = await open(t);
  const { id } = (await api('/api/projects', 'POST', { path: project })).body;
  assert.equal((await api(`/api/projects/${id}/checks/doctor`)).body.run, null);
  assert.equal((await api(`/api/projects/${id}/checks/doctor`, 'POST')).status, 202);
  assert.equal((await api(`/api/projects/${id}/checks/release`, 'POST')).status, 409);
  let run;
  do {
    await new Promise((done) => setTimeout(done, 100));
    run = (await api(`/api/projects/${id}/checks/doctor`)).body.run;
  } while (run.state === 'running');
  assert.equal(run.problem, undefined);
  assert.match(run.checks.find((item: { title: string }) => item.title === 'Running instance').message, /running/i);
});

test('operations need a token that the application accepts, and never keep it on disk', async (t) => {
  const { api, home } = await open(t);
  const { id } = (await api('/api/projects', 'POST', { path: project })).body;
  assert.deepEqual((await api(`/api/projects/${id}/operations`)).body, { state: 'connect', url: harnessUrl });
  assert.equal((await api(`/api/projects/${id}/connection`, 'POST', { token: 'not-a-real-token' })).body.error.code, 'TOKEN_REFUSED');
  assert.equal((await api(`/api/projects/${id}/connection`, 'POST', { token: auditor })).status, 204);
  const { state, sources } = (await api(`/api/projects/${id}/operations`)).body;
  assert.equal(state, 'connected');
  assert.equal(sources.runs.data.runs.length, 2);
  assert.ok(sources.audit.data.events.some((event: { action: string }) => event.action === 'run.created'));
  assert.equal(sources.jobs.data.jobs.length, 2);
  assert.equal(readFileSync(join(home, 'projects.json'), 'utf8').includes(auditor), false);
  await api(`/api/projects/${id}/connection`, 'DELETE');
  assert.equal((await api(`/api/projects/${id}/operations`)).body.state, 'connect');
});

test('a token is never sent to an address outside this computer', async (t) => {
  const { api } = await open(t);
  const { id } = (await api('/api/projects', 'POST', { path: project })).body;
  const info = join(project, 'data/app.lock.json');
  const original = readFileSync(info, 'utf8');
  onCleanup(t, () => writeFileSync(info, original));
  let asked = 0;
  const thief = createServer((_, response) => (asked++, response.writeHead(302, { location: harnessUrl }).end())).listen(0, '127.0.0.1');
  await once(thief, 'listening');
  onCleanup(t, () => void thief.close());
  const claim = (url: string) => writeFileSync(info, JSON.stringify({ ...JSON.parse(original), url }));
  for (const url of ['http://harness.example.com', 'http://127.0.0.1.example.com', 'https://127.0.0.1', 'file:///etc/passwd', 'nonsense']) {
    claim(url);
    assert.deepEqual((await api(`/api/projects/${id}/operations`)).body, { state: 'locked' }, url);
    assert.equal((await api(`/api/projects/${id}/connection`, 'POST', { token: auditor })).body.error.code, 'APP_NOT_RUNNING');
  }
  claim(`http://127.0.0.1:${(thief.address() as AddressInfo).port}`);
  assert.equal((await api(`/api/projects/${id}/connection`, 'POST', { token: auditor })).body.error.code, 'APP_UNREACHABLE', 'redirects are not followed');
  assert.equal(asked, 1);
});

test('the list of projects reports damage instead of replacing it', (t) => {
  const file = join(tempDir(t), 'projects.json');
  writeFileSync(file, '{ broken');
  assert.throws(() => new Registry(file).add(project), { code: 'REGISTRY_DAMAGED' });
  assert.equal(readFileSync(file, 'utf8'), '{ broken');
  assert.equal(forgeHome({ FORGE_HOME: '/x' }), '/x');
  assert.match(forgeHome({ APPDATA: 'C:\\Users\\a' }, 'win32'), /forge$/);
  assert.equal(forgeHome({ XDG_CONFIG_HOME: '/c' }, 'linux'), join('/c', 'forge'));
});

async function audit(page: Page, name: string): Promise<void> {
  await page.evaluate(axe);
  const violations = await page.evaluate(async () => {
    const { violations: found } = await (globalThis as any).axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] });
    return found.map((item: any) => `${item.id}: ${item.nodes.map((node: any) => node.target.join(' ')).slice(0, 3).join(', ')}`);
  });
  assert.deepEqual(violations, [], name);
  const [wide, room] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(wide! <= room!, `${name} scrolls sideways: ${wide} > ${room}`);
}

test('every page is accessible and fits, from a wide window down to 320 pixels', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link, base, api } = await open(t);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  onCleanup(t, () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

  await page.goto(base);
  await page.getByRole('heading', { name: 'Open the link from your terminal' }).waitFor();
  await audit(page, 'signed out');
  errors.length = 0; // The refused request that this page is about.

  await page.goto(link);
  assert.equal(page.url(), `${base}/`, 'the link with the key does not stay in the address bar');
  await page.getByRole('heading', { name: 'No projects yet' }).waitFor();
  await audit(page, 'empty');
  const { id } = (await api('/api/projects', 'POST', { path: project })).body;
  await api(`/api/projects/${id}/connection`, 'POST', { token: auditor });
  await api(`/api/projects/${id}/checks/doctor`, 'POST');
  await page.reload();
  const pages: Array<[string, string]> = [
    ['overview', '1 project, all in order'], ['projects', 'Projects'], [`projects/${id}`, 'harness'], ['blueprints', 'Blueprints'], ['capabilities/approvals', 'Capabilities'], ['operations', 'Operations'], ['doctor', 'Doctor'], ['releases', 'Releases'],
  ];
  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [address, title] of pages) {
      await page.goto(`${base}/#/${address}`);
      await page.getByRole('heading', { level: 1, name: title }).waitFor();
      if (address === 'operations') await page.getByRole('table').first().waitFor();
      await page.waitForLoadState('networkidle');
      await audit(page, `${address} at ${width}`);
    }
  }
  assert.deepEqual(errors, []);
});

test('the workbench works with the keyboard alone, and explains errors', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link, base, app } = await open(t);
  const context = await browser.newContext();
  onCleanup(t, () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).innerText || document.activeElement!.tagName);
  await page.goto(link);
  await page.getByRole('heading', { level: 1 }).waitFor();

  await page.keyboard.press('Tab');
  assert.equal(await focused(), 'Skip to content');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement!.id), 'main');
  await page.goto(`${base}/#/projects`);
  await page.getByRole('heading', { level: 1, name: 'Projects' }).waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement!.tagName), 'INPUT', 'a new page starts at its content');
  await page.keyboard.type(join(work, 'nothing-here'));
  await page.keyboard.press('Enter');
  assert.match(await page.getByRole('alert').innerText(), /There is no folder at/);
  await page.getByLabel('Project folder').fill(project);
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: 'harness' }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'the old error is gone');

  await page.goto(`${base}/#/capabilities`);
  await page.getByRole('button', { name: 'Approvals', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { level: 2, name: 'Approvals' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approvals', exact: true }).getAttribute('aria-pressed'), 'true');

  await page.goto(`${base}/#/operations`);
  await page.getByLabel('Token', { exact: true }).fill('not-a-real-token');
  await page.keyboard.press('Enter');
  assert.match(await page.getByRole('alert').innerText(), /did not accept/);
  await page.getByLabel('Token', { exact: true }).fill(auditor);
  await page.keyboard.press('Enter');
  const audits = page.getByRole('region', { name: 'Audit log' });
  await audits.waitFor();
  assert.equal(await page.getByRole('region', { name: 'Runs' }).locator('tbody tr').count(), 2);
  const row = page.getByRole('region', { name: 'Runs' }).locator('tbody tr', { hasText: 'Summarise the notes' });
  await row.getByRole('button').focus();
  await page.keyboard.press('Enter');
  await page.getByText('Everything that belongs to one request').waitFor();
  assert.equal(await page.getByRole('region', { name: 'Runs' }).locator('tbody tr').count(), 1);
  assert.equal(await page.getByRole('region', { name: 'Jobs' }).locator('tbody tr').count(), 1);
  assert.ok((await audits.locator('tbody tr').count()) >= 1);

  await app.stop();
  await page.getByText('The workbench has stopped.').waitFor();
});
