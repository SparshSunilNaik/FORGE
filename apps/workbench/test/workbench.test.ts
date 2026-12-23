/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { create, installDependencies, loadAssets, planCreate } from '@forge-foundation/project';
import { acquireInstanceLock } from '@forge-foundation/lifecycle';
import { onCleanup, tempDir } from '@forge-foundation/testing';
import type { Browser, Page } from 'playwright-core';
import { createWorkbench, forgeHome, launchUrl, quote, Registry, stateOf } from '../dist/index.js';
import { audit, launchChrome } from './support.ts';

const assets = loadAssets(join(import.meta.dirname, '../../cli/assets'));
const webDir = join(assets.dir, 'workbench');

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
  browser = await launchChrome();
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
  const createIn = realpathSync(tempDir(t));
  const app = createWorkbench({ assets, webDir, home, port: 0, createIn: [createIn] });
  await app.start();
  onCleanup(t, () => app.stop());
  const link = launchUrl(app);
  const base = new URL(link).origin;
  const key = link.split('/').at(-1)!;
  const api = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: (response.status === 204 ? undefined : await response.json()) as any };
  };
  return { app, home, createIn, link, base, key, api };
}

async function visit(t: TestContext, link: string, options: Parameters<Browser['newContext']>[0] = {}): Promise<Page> {
  const context = await browser!.newContext(options);
  onCleanup(t, () => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(link);
  await page.getByRole('heading', { level: 1 }).waitFor();
  return page;
}

test('nothing is readable or changeable without the launch link', async (t) => {
  const { base, key, link, home } = await open(t);
  assert.match(base, /^http:\/\/127\.0\.0\.1:/);
  for (const path of ['session', 'catalog', 'environment', 'projects']) assert.equal((await fetch(`${base}/api/${path}`)).status, 401, path);
  assert.equal((await fetch(link)).headers.get('set-cookie'), null, 'a cookie would reach every other server on this computer');
  const post = (headers: Record<string, string>) => fetch(`${base}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ path: project }) });
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ cookie: `forge_forge-workbench=${key}` })).status, 401);
  assert.equal((await post({ authorization: `Bearer ${(await open(t)).key}` })).status, 401, 'the key of another start does not work');
  assert.equal(existsSync(join(home, 'projects.json')), false);
  assert.deepEqual(readdirSync(home), [], 'the key is not written down');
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
  assert.deepEqual(detail.files.find((item: { path: string }) => item.path === 'src/forge/http.ts').from, { kind: 'capability', id: 'http' });
  assert.equal(detail.manifest.envPrefix, 'HARNESS_');
  assert.ok(detail.manifest.packages.some((item: { id: string; version: string }) => item.id === 'jobs' && item.version === assets.version));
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
  const count = (state: string) => run.checks.filter((item: { state: string }) => item.state === state).length;
  assert.deepEqual((await api('/api/projects')).body.projects[0].doctor, { at: run.finishedAt, failed: count('failed'), warnings: count('advice') }, 'the list repeats what doctor found, and nothing else');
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
  assert.equal((await api(`/api/projects/${id}/connection`, 'POST', { token: auditor })).body.error.code, 'TOKEN_REFUSED', 'redirects are not followed');
  assert.equal(asked, 1);
});

test('release checks list what has not run, say why, and call only a complete run ready', { timeout: 300_000 }, async (t) => {
  assert.deepEqual(
    [{ status: 'pass', message: 'x' }, { status: 'warn', message: 'x' }, { status: 'skip', message: 'x' }, { status: 'fail', message: 'x' }, { status: 'fail', message: 'Not run, because dependencies are not in order.' }, { status: 'fail', message: 'There is no "build" script in package.json.' }].map((item) => stateOf(item as never)),
    ['passed', 'advice', 'skipped', 'failed', 'not-run', 'unsupported'],
  );
  const { api } = await open(t);
  const { id } = (await api('/api/projects', 'POST', { path: project })).body;
  const before = (await api(`/api/projects/${id}/checks/release`)).body;
  assert.equal(before.run, null);
  assert.ok(before.plan.length > 10 && before.plan.every((item: { state: string }) => item.state === 'not-run'));
  const { run: started } = (await api(`/api/projects/${id}/checks/release`, 'POST')).body;
  assert.deepEqual([started.checks.length, started.ready], [before.plan.length, undefined], 'nothing is ready while it runs');
  let run;
  do {
    await new Promise((done) => setTimeout(done, 300));
    run = (await api(`/api/projects/${id}/checks/release`)).body.run;
  } while (run.state === 'running');
  // The order and names of the plan are those of the real run.
  assert.deepEqual(run.checks.map((item: { id: string; title: string }) => [item.id, item.title]), before.plan.map((item: { id: string; title: string }) => [item.id, item.title]));
  const state = (name: string) => run.checks.find((item: { id: string }) => item.id === name).state;
  assert.deepEqual([state('git'), state('tests'), state('build')], ['failed', 'passed', 'passed']);
  assert.ok(run.checks.find((item: { id: string }) => item.id === 'tests').ms > 0);
  assert.equal(run.ready, false, 'the project is not in Git');
});

test('a preview writes nothing, and only what it showed can be created', async (t) => {
  const { api, base, key, createIn: parent } = await open(t);
  const request = { blueprint: 'minimal-service', name: 'notes', parent, capabilities: ['backup'] };
  const { status, body: preview } = await api('/api/creations/preview', 'POST', request);
  assert.equal(status, 200);
  assert.deepEqual([preview.root, preview.capabilities.sort()], [join(parent, 'notes'), ['backup', 'http', 'storage']]);
  assert.match(preview.command, /^forge create \S+notes['"]? --blueprint minimal-service --with backup$/);
  assert.deepEqual(readdirSync(parent), [], 'the preview wrote something');

  const send = (headers: Record<string, string>, body: unknown = { ...request, confirm: preview.confirm, install: false }) => fetch(`${base}/api/creations`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await send({})).status, 401);
  assert.equal((await send({ cookie: `forge_forge-workbench=${key}; key=${key}` })).status, 401, 'a cookie authorizes nothing');
  assert.equal((await send({ authorization: `Bearer ${key}`, origin: 'http://127.0.0.1:9999' })).status, 403, 'another server on this computer may not ask');
  assert.equal((await send({ authorization: `Bearer ${key}`, 'content-type': 'text/plain' })).status, 400);
  for (const change of [{ name: 'other' }, { capabilities: [] }, { blueprint: 'agent-harness' }, { confirm: '0'.repeat(64) }]) {
    assert.equal((await api('/api/creations', 'POST', { ...request, confirm: preview.confirm, install: false, ...change })).body.error.code, 'PREVIEW_OUTDATED', JSON.stringify(change));
  }
  assert.equal((await api('/api/creations', 'POST', { ...request, install: false })).status, 400, 'without a confirmation');
  assert.deepEqual(readdirSync(parent), []);

  const { status: created, body: run } = await api('/api/creations', 'POST', { ...request, confirm: preview.confirm, install: false });
  assert.equal(created, 201);
  assert.deepEqual([run.state, run.installed, run.root], ['finished', false, preview.root]);
  for (const { path } of preview.files) assert.ok(existsSync(join(preview.root, path)), path);
  const [listed] = (await api('/api/projects')).body.projects;
  assert.deepEqual([listed.id, listed.name, listed.capabilities.sort()], [run.project, 'notes', ['backup', 'http', 'storage']]);
  assert.deepEqual(readdirSync(parent), ['notes'], 'nothing is left beside it');
  assert.equal((await api('/api/creations', 'POST', { ...request, confirm: preview.confirm, install: false })).body.error.code, 'PATH_TAKEN');
  assert.equal((await api('/api/creations/none')).status, 404);
});

test('projects are created only in new folders below the allowed ones', async (t) => {
  const { api, createIn: parent } = await open(t);
  const outside = realpathSync(tempDir(t));
  const inside = (name: string) => (mkdirSync(join(parent, name), { recursive: true }), join(parent, name));
  symlinkSync(outside, join(parent, 'way-out'), 'junction');
  symlinkSync(join(outside, 'nothing'), join(parent, 'dangling'), 'junction');
  symlinkSync(inside('real'), join(parent, 'fine'), 'junction');
  writeFileSync(join(parent, 'file'), '');
  create(planCreate(assets, { root: join(parent, 'existing'), blueprint: 'minimal-service' }));
  const code = async (change: object) => (await api('/api/creations/preview', 'POST', { blueprint: 'minimal-service', name: 'fresh', parent, capabilities: [], ...change })).body.error?.code;
  for (const name of ['../up', '..', '.', 'a/b', 'a\\b', '/etc', 'Caps', '-x', 'x-', 'a b', '$(id)', 'x\0y', '']) assert.equal(await code({ name }), 'NAME_INVALID', name);
  for (const name of ['existing', 'file', 'real', 'dangling']) assert.ok(['PATH_TAKEN', 'NAME_INVALID'].includes(await code({ name })), name);
  for (const [where, expected] of [
    ['relative', 'PATH_NOT_ABSOLUTE'], [`${parent}\0/x`, 'PATH_NOT_ABSOLUTE'], [join(parent, 'gone'), 'PATH_MISSING'], [join(parent, 'file'), 'PATH_NOT_FOLDER'], [outside, 'PATH_NOT_ALLOWED'], [`${parent}/..`, 'PATH_NOT_ALLOWED'],
    [`${parent}/real/../..`, 'PATH_NOT_ALLOWED'], [join(parent, 'way-out'), 'PATH_NOT_ALLOWED'], [inside('.ssh'), 'PATH_NOT_ALLOWED'], [inside('code/.git/hooks'), 'PATH_NOT_ALLOWED'], [inside('Library/x'), 'PATH_NOT_ALLOWED'], [inside('node_modules'), 'PATH_NOT_ALLOWED'], [inside('x/Node_Modules'), 'PATH_NOT_ALLOWED'],
    [join(parent, 'existing'), 'INSIDE_PROJECT'], [join(parent, 'existing/src'), 'INSIDE_PROJECT'],
  ] as const) assert.equal(await code({ parent: where }), expected, where);
  assert.equal(await code({ blueprint: 'nope' }), 'BLUEPRINT_UNKNOWN');
  assert.equal(await code({ capabilities: ['nope'] }), 'CAPABILITY_UNKNOWN');
  assert.equal(await code({ extra: true }), 'BODY_INVALID');
  const linked = (await api('/api/creations/preview', 'POST', { blueprint: 'minimal-service', name: 'fresh', parent: join(parent, 'fine'), capabilities: [] })).body;
  assert.equal(linked.root, join(parent, 'real', 'fresh'), 'a link inside is shown as the folder it means');
  assert.deepEqual(readdirSync(outside), []);
});

test('looking at a project never runs its code', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link, base, api, createIn } = await open(t);
  const root = join(createIn, 'watched');
  create(planCreate(assets, { root, blueprint: 'minimal-service' }));
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'src/forge/describe.ts'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('it-ran', '');\nprocess.exit(1);\n");
  const { id } = (await api('/api/projects', 'POST', { path: root })).body;
  const page = await visit(t, link);
  for (const address of ['overview', 'projects', `projects/${id}`, `operations/${id}`, `doctor/${id}`, `releases/${id}`]) {
    await page.goto(`${base}/#/${address}`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.waitForLoadState('networkidle');
  }
  assert.equal(existsSync(join(root, 'it-ran')), false);
  await page.goto(`${base}/#/operations/${id}`);
  await page.getByRole('button', { name: 'Check if it is running' }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(existsSync(join(root, 'it-ran')), true, 'this test would not have noticed');
});

test('a connected application that stops is not asked by running its code again and again', async (t) => {
  const { api, createIn } = await open(t);
  const root = join(createIn, 'stops');
  create(planCreate(assets, { root, blueprint: 'minimal-service' }));
  const [path, count] = [join(root, 'data/app.lock'), join(root, 'count')];
  mkdirSync(join(root, 'node_modules'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'src/forge/describe.ts'), `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(count)}, 'x');\nconsole.log(${JSON.stringify(JSON.stringify({ dataDir: join(root, 'data'), lock: path }))});\n`);
  const app = createServer((_, response) => response.end('{}')).listen(0, '127.0.0.1');
  await once(app, 'listening');
  onCleanup(t, () => void app.close());
  const lock = acquireInstanceLock(path, { url: `http://127.0.0.1:${(app.address() as AddressInfo).port}` });
  onCleanup(t, () => lock.release());
  const { id } = (await api('/api/projects', 'POST', { path: root })).body;
  assert.equal((await api(`/api/projects/${id}/connection`, 'POST', { token: 'a-token-that-this-application-accepts' })).status, 204);
  assert.equal((await api(`/api/projects/${id}/operations`)).body.state, 'connected');
  lock.release();
  for (let i = 0; i < 3; i++) assert.equal((await api(`/api/projects/${id}/operations`)).body.state, 'stopped');
  assert.equal(readFileSync(count, 'utf8'), 'x', 'the code ran more than once');
});

test('a project with a damaged package.json can still be shown and forgotten', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link, base, api, createIn } = await open(t);
  const root = join(createIn, 'odd');
  create(planCreate(assets, { root, blueprint: 'minimal-service' }));
  const file = join(root, 'package.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version: { a: 1 } }));
  const { id } = (await api('/api/projects', 'POST', { path: root })).body;
  const page = await visit(t, link);
  await page.goto(`${base}/#/projects/${id}`);
  await page.getByRole('heading', { level: 1, name: 'odd' }).waitFor();
  await page.getByRole('button', { name: 'Remove from workbench' }).waitFor();
});

test('a path is quoted so that a terminal takes it as a name', { skip: process.platform === 'win32' }, () => {
  for (const name of ['plain', 'two words', '$(touch hacked)', '`touch hacked`', "it's; touch hacked", '"$HOME"', 'a\\b']) {
    assert.equal(execFileSync('/bin/sh', ['-c', `printf %s ${quote(name, false)}`], { encoding: 'utf8' }), name);
  }
  assert.deepEqual(['C:\\a b', 'C:\\$(x)', "C:\\%a%'"].map((name) => quote(name, true)), ['"C:\\a b"', "'C:\\$(x)'", "'C:\\%a%'''"]);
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
  await page.waitForURL(`${base}/#/overview`); // The key does not stay in the address bar.
  await page.getByRole('heading', { level: 1, name: 'Build AI applications on your own computer' }).waitFor();
  await audit(page, 'first visit');
  const { id } = (await api('/api/projects', 'POST', { path: project })).body;
  await api(`/api/projects/${id}/connection`, 'POST', { token: auditor });
  await api(`/api/projects/${id}/checks/doctor`, 'POST');
  const moved = join(tempDir(t), 'moved');
  create(planCreate(assets, { root: moved, blueprint: 'minimal-service' }));
  const { id: gone } = (await api('/api/projects', 'POST', { path: moved })).body;
  rmSync(moved, { recursive: true });
  await page.reload();
  const pages: Array<[string, string]> = [
    ['overview', 'Build AI applications on your own computer'], ['projects', 'Projects'], [`projects/${id}`, 'harness'], [`projects/${id}/architecture`, 'harness'], [`projects/${gone}`, 'moved'], ['blueprints', 'Blueprints'], ['blueprints/local-ai-web', 'Local AI assistant'], ['capabilities/approvals', 'Capabilities'], ['operations', 'Operations'], ['doctor', 'Doctor'], ['releases', 'Releases'], ['create', 'What do you want to build?'], ['create/minimal-service', 'Configure your Backend service'],
  ];
  for (const width of [1920, 1440, 1024, 768, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [address, title] of pages) {
      await page.goto(`${base}/#/${address}`);
      await page.getByRole('heading', { level: 1, name: title }).waitFor();
      if (address === 'operations') await page.getByRole('table').first().waitFor();
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.querySelectorAll('details').forEach((item) => (item.open = true)));
      await audit(page, `${address} at ${width}`);
      assert.doesNotMatch(await page.locator('main').innerText(), /undefined|null|NaN|\[object/, address);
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
  assert.equal(await page.evaluate(() => document.activeElement!.closest('main')?.id), 'main', 'a new page starts at its content');
  await page.getByRole('textbox', { name: /^Project folder/ }).focus();
  await page.keyboard.type(join(work, 'nothing-here'));
  await page.keyboard.press('Enter');
  assert.match(await page.getByRole('alert').innerText(), /There is no folder at/);
  await page.getByRole('textbox', { name: /^Project folder/ }).fill(project);
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: 'harness', exact: true }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'the old error is gone');

  await page.goto(`${base}/#/capabilities`);
  await page.getByRole('button', { name: 'Approvals', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { level: 2, name: 'Approvals' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Approvals', exact: true }).getAttribute('aria-pressed'), 'true');

  await page.goto(`${base}/#/operations`);
  await page.getByRole('button', { name: 'Check if it is running' }).focus();
  await page.keyboard.press('Enter');
  await page.getByLabel(/^Token/).fill('not-a-real-token');
  await page.keyboard.press('Enter');
  assert.match(await page.getByRole('alert').innerText(), /did not accept/);
  await page.getByLabel(/^Token/).fill(auditor);
  await page.keyboard.press('Enter');
  const rows = (name: string) => page.getByRole('region', { name }).locator('tbody tr');
  await rows('Runs').first().waitFor();
  assert.equal(await rows('Runs').count(), 2);
  await page.getByRole('searchbox', { name: 'Filter' }).fill('summarise');
  assert.equal(await rows('Runs').count(), 1);
  await rows('Runs').getByRole('button').focus();
  await page.keyboard.press('Enter');
  const record = page.getByRole('complementary', { name: 'Record' });
  await record.getByRole('heading', { name: 'Summarise the notes' }).waitFor();
  await record.getByRole('button', { name: 'Show everything related' }).focus();
  await page.keyboard.press('Enter');
  await page.getByText('Everything that belongs to one request').waitFor();
  const kinds = await rows('One request').locator('td:nth-child(2)').allInnerTexts();
  assert.deepEqual([kinds.filter((kind) => kind === 'Run').length, kinds.filter((kind) => kind === 'Job').length, kinds.includes('Audit event')], [1, 1, true]);
  await page.getByRole('button', { name: 'Back to all' }).click();
  await page.getByRole('button', { name: /^Audit log/ }).click();
  await rows('Audit log').first().waitFor();

  await app.stop();
  await page.getByText('The workbench has stopped.').waitFor();
});

test('the assembly shows the relations of the registry, and its parts explain themselves', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link, base } = await open(t);
  const page = await visit(t, link, { viewport: { width: 1440, height: 900 } });
  await page.goto(`${base}/#/capabilities`);
  const stage = page.getByRole('region', { name: 'Architecture' });
  await stage.getByRole('button', { name: 'Tools', exact: true }).click();
  await page.waitForURL(/capabilities\/tools$/);
  const panel = page.getByRole('region', { name: 'Tools', exact: true });
  await panel.waitFor();
  const words = async (word: string) => (await stage.locator('.name', { has: page.locator('small', { hasText: word }) }).locator('span').allInnerTexts()).sort();
  assert.deepEqual(await words('needed'), ['Approvals', 'Audit log', 'Foundation', 'Permissions', 'Storage']);
  assert.deepEqual(await words('uses it'), ['MCP servers']);
  await panel.getByText('Gives an AI model things it can do').waitFor();
  assert.doesNotMatch(await panel.innerText(), /src\/forge\/tools\.ts/, 'details wait until somebody asks for them');
  await panel.getByText('Technical details').click();
  assert.match(await panel.innerText(), /src\/forge\/tools\.ts/);
  await panel.getByRole('button', { name: 'Storage' }).click();
  await page.getByRole('region', { name: 'Storage', exact: true }).getByText('storage.busyTimeoutMs').waitFor();
  await stage.getByRole('button', { name: 'Assembled view' }).click();
  await stage.getByRole('button', { name: 'Text list' }).click();
  await stage.getByRole('list', { name: 'Capabilities, highest first' }).getByRole('button', { name: /^MCP servers/ }).click();
  await page.waitForURL(/capabilities\/mcp$/);
  await page.getByRole('searchbox', { name: 'Search' }).fill('decisionMinutes');
  assert.deepEqual(await page.getByRole('list', { name: 'Found capabilities' }).getByRole('link').allInnerTexts(), ['Approvals']);
  // The packages are a separate thing, and one that no capability imports says so by its empty row.
  const testing = page.getByRole('region', { name: 'Packages by capability' }).getByRole('row', { name: /^testing/ });
  assert.equal(await testing.locator('.pin').count(), 0);
});

test('a project is designed, reviewed and created in the browser', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link, createIn } = await open(t);
  const page = await visit(t, link, { viewport: { width: 1440, height: 900 } });
  // The introduction greets a person once, and can be opened again.
  await page.getByRole('region', { name: 'How FORGE works' }).getByRole('button', { name: 'Got it' }).click();
  await page.reload();
  await page.getByRole('heading', { name: 'What do you want to do?' }).waitFor();
  assert.equal(await page.getByRole('region', { name: 'How FORGE works' }).count(), 0);
  await page.getByRole('button', { name: /^Learn how FORGE works/ }).click();
  await audit(page, 'introduction');
  await page.getByRole('dialog', { name: 'How FORGE works' }).getByRole('link', { name: 'Create an application' }).click();
  await page.getByRole('heading', { level: 1, name: 'What do you want to build?' }).waitFor();
  await page.getByRole('button', { name: /^Choose this\s+Backend service$/ }).click();
  await page.getByRole('heading', { level: 1, name: 'Configure your Backend service' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement!.tagName), 'H1', 'the next step is announced');
  const extra = page.getByRole('list', { name: 'Extra capabilities' });
  const [log, storage] = [extra.getByRole('checkbox', { name: /^Audit log/ }), extra.getByRole('checkbox', { name: /^Storage/ })];
  await log.check();
  assert.equal(await storage.isChecked(), true, 'what it needs comes along');
  await extra.getByText('Needed by Audit log').waitFor();
  await storage.uncheck();
  assert.equal(await log.isChecked(), false, 'and what rests on it leaves with it');
  await log.check();
  const name = page.getByRole('textbox', { name: /^Name/ });
  await name.fill('Not A Name');
  await page.getByRole('button', { name: 'Continue to review' }).click();
  await page.getByText('For example: not-a-name').waitFor();
  assert.deepEqual([await name.getAttribute('aria-invalid'), await name.evaluate((item) => item === document.activeElement)], ['true', true]);
  await name.fill('ledger');
  await page.getByText(join(createIn, 'ledger'), { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Continue to review' }).click();
  await page.getByRole('heading', { level: 1, name: 'Review ledger' }).waitFor();
  // Going back keeps what was chosen.
  await page.getByRole('list', { name: 'Steps' }).getByRole('button', { name: 'Configure' }).click();
  assert.deepEqual([await name.inputValue(), await log.isChecked()], ['ledger', true]);
  await page.getByRole('button', { name: 'Continue to review' }).click();
  await page.getByRole('heading', { level: 1, name: 'Review ledger' }).waitFor();
  await audit(page, 'review');
  await page.getByText(join(createIn, 'ledger'), { exact: true }).waitFor();
  assert.deepEqual(readdirSync(createIn), []);
  await page.getByRole('checkbox', { name: /Install the packages now/ }).uncheck();
  await page.getByRole('button', { name: 'Create ledger' }).click();
  await page.getByRole('heading', { level: 1, name: 'ledger is ready' }).waitFor();
  await page.getByText('Packages not installed, as you chose').waitFor();
  await audit(page, 'created');
  assert.ok(existsSync(join(createIn, 'ledger/src/forge/audit.ts')));
  await page.getByRole('link', { name: 'Open ledger' }).click();
  await page.getByRole('heading', { level: 1, name: 'ledger' }).waitFor();
  await page.getByRole('button', { name: 'Remove from workbench' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove from workbench' }).click();
  await page.getByRole('heading', { name: 'No projects yet' }).waitFor();
  assert.ok(existsSync(join(createIn, 'ledger/package.json')), 'removing keeps the files');
});

test('the page follows an installation to its end', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link, base, createIn } = await open(t);
  const page = await visit(t, link);
  await page.goto(`${base}/#/create/minimal-service`);
  await page.getByRole('textbox', { name: /^Name/ }).fill('hello');
  await page.getByRole('button', { name: 'Continue to review' }).click();
  await page.getByRole('button', { name: 'Create hello' }).click();
  await page.getByRole('heading', { level: 1, name: 'hello is ready' }).waitFor({ timeout: 90_000 });
  await page.getByText('Packages installed').waitFor();
  assert.ok(existsSync(join(createIn, 'hello/node_modules/zod')));
  await page.getByRole('button', { name: 'Run diagnostics' }).click();
  await page.getByRole('heading', { level: 1, name: 'Doctor' }).waitFor();
  await page.getByRole('status').filter({ hasText: /No check failed|All in order/ }).waitFor();
});

test('the keyboard goes anywhere, and motion can be turned off', async (t) => {
  if (!browser) return t.skip('Google Chrome is not installed');
  const { link } = await open(t);
  const page = await visit(t, link, { reducedMotion: 'reduce' });
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search' });
  await dialog.waitFor();
  await page.keyboard.type('retries');
  assert.deepEqual(await dialog.getByRole('option').allInnerTexts(), ['Background jobs\nCapabilities']);
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: 'Background jobs', exact: true }).waitFor();
  assert.equal(await dialog.count(), 0);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await dialog.waitFor();
  await audit(page, 'palette');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
});
