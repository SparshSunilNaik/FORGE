// Creates forge-reference-harness with the packed CLI, as a user would, and puts it through real
// work and real failures. Uses only the command line, the application's HTTP API and its files.
//
//   node scripts/reference.mjs [--evidence <folder>]
//
// With FORGE_OLLAMA_URL (and FORGE_OLLAMA_MODEL) a real model does the work. Without it, a scripted
// endpoint that speaks Ollama's protocol takes its place, and the evidence says so.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync, closeSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { git, installCli, npm, run } from './lib.mjs';

const root = join(import.meta.dirname, '..');
const evidenceDir = process.argv.includes('--evidence') ? process.argv[process.argv.indexOf('--evidence') + 1] : undefined;
const live = process.env.FORGE_OLLAMA_URL;
const model = live ? (process.env.FORGE_OLLAMA_MODEL ?? 'qwen3:4b') : 'scripted';
const NAME = 'forge-reference-harness';
const evidence = [];

async function step(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    evidence.push({ step: name, ok: true, ms: Math.round(performance.now() - t0), ...(detail === undefined ? {} : { detail }) });
    console.log(`ok    ${name}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  } catch (error) {
    evidence.push({ step: name, ok: false, ms: Math.round(performance.now() - t0), detail: error.message });
    console.error(`FAIL  ${name}\n${error.stack}`);
    throw error;
  }
}

/** Answers like a model that follows the goal. It performs no inference. */
function scriptedOllama() {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const send = (value) => response.end(`${JSON.stringify(value)}\n`);
    if (request.url === '/api/version') return send({ version: 'scripted' });
    if (request.url === '/api/tags') return send({ models: [{ name: 'scripted' }] });
    if (request.url === '/api/show') return send({ capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 8192 } });
    if (request.url !== '/api/chat') return response.end('Scripted endpoint');
    const { messages } = JSON.parse(body);
    const goal = messages.find((message) => message.role === 'user').content;
    const answered = messages.at(-1).role === 'tool';
    const done = { done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 };
    if (/slowly/.test(goal)) await sleep(1500);
    if (answered || /story|slowly/.test(goal)) return send({ message: { content: 'The task is finished.' }, ...done });
    const file = /file named (\S+)/.exec(goal)?.[1];
    const call = file ? { name: 'workspace__write_file', arguments: { path: file, content: 'hello' } } : { name: 'workspace__list_files', arguments: { path: '.' } };
    send({ message: { content: '', tool_calls: [{ function: call }] }, ...done });
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) })));
}

const work = mkdtempSync(join(tmpdir(), 'forge-reference-'));
const app = join(work, NAME);
const children = new Set();
const endpoint = live ? { url: live, close() {} } : await scriptedOllama();
let forge;

/** Every file of a project except what npm and the application add, as one hash. */
function contentHash(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    const name = file.slice(dir.length + 1).replaceAll('\\', '/');
    if (/^(node_modules|\.git|data|\.forge\/history)\/|package-lock\.json$|manifest\.json$/.test(name)) continue;
    hash.update(name).update(readFileSync(file));
  }
  return hash.digest('hex');
}

/** Start the application as its own process and wait until it says that it is ready. */
async function start(env = {}) {
  const child = spawn(process.execPath, ['src/main.ts'], { cwd: app, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  children.add(child);
  let log = '';
  child.stdout.on('data', (data) => (log += data));
  child.stderr.on('data', (data) => (log += data));
  const exited = new Promise((done) => child.once('exit', (code, signal) => (children.delete(child), done({ code, signal }))));
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw Object.assign(new Error(`The application ended: ${log.slice(-1500)}`), { log });
    const info = existsSync(join(app, 'data/app.lock.json')) ? JSON.parse(readFileSync(join(app, 'data/app.lock.json'), 'utf8')) : {};
    if (info.pid === child.pid && info.url && (await fetch(`${info.url}/readyz`).catch(() => undefined))?.ok) {
      return {
        url: info.url,
        log: () => log,
        kill: () => (child.kill('SIGKILL'), exited),
        stop: () => (child.send('forge:shutdown'), exited),
      };
    }
    await sleep(100);
  }
  throw new Error(`Not ready: ${log.slice(-1500)}`);
}

let running;
const client = (token) => async (path, body) => {
  const response = await fetch(running.url + path, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  });
  return { status: response.status, body: await response.json().catch(() => undefined) };
};
/** A person signed in with a password, as the console does it. Works again after every restart. */
async function signIn(username, password) {
  const login = await fetch(`${running.url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await (await fetch(`${running.url}/api/session`, { headers: { cookie } })).json();
  return async (path, body) => {
    const response = await fetch(running.url + path, { method: 'POST', body: JSON.stringify(body), headers: { cookie, 'x-forge-csrf': csrfToken, 'content-type': 'application/json' } });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  };
}
async function until(call, id, ...statuses) {
  const deadline = Date.now() + (live ? 300_000 : 30_000);
  while (Date.now() < deadline) {
    const { body } = await call(`/api/runs/${id}`);
    if (statuses.includes(body.status)) return body;
    if (['failed', 'cancelled', 'succeeded'].includes(body.status)) throw new Error(`The run ended as ${body.status}: ${body.error?.message ?? body.answer}`);
    await sleep(150);
  }
  throw new Error(`The run did not become ${statuses.join(' or ')}.`);
}

let failed = false;
try {
  await step('Install the packed CLI away from the repository', async () => {
    forge = await installCli(root, join(work, 'cli'));
    return (await forge(['--version'], work)).stdout.trim();
  });
  const cli = async (args, cwd = app, options) => {
    const result = await forge([...args, '--json'], cwd, options);
    if (result.code !== 0) throw new Error(`forge ${args.join(' ')} exited with ${result.code}: ${result.output}`);
    return JSON.parse(result.stdout).data;
  };
  await step('Create the harness with the documented command', async () => {
    const data = await cli(['create', NAME, '--blueprint', 'agent-harness', '--git'], work);
    return `${data.changes.length} files`;
  });
  await step('Creating it again elsewhere gives identical files', async () => {
    mkdirSync(join(work, 'again'));
    await cli(['create', NAME, '--blueprint', 'agent-harness', '--no-install'], join(work, 'again'));
    assert.equal(contentHash(join(work, 'again', NAME)), contentHash(app));
    return contentHash(app).slice(0, 16);
  });
  await step('Its own tests pass', async () => {
    const { code, output } = await npm(['test'], app);
    assert.equal(code, 0, output);
    return `${/(?:ℹ|#) pass (\d+)/.exec(output)[1]} passed`;
  });

  writeFileSync(join(app, 'config/local.json'), JSON.stringify({ schemaVersion: 1, http: { port: 0 }, logging: { format: 'json' }, models: { baseUrl: endpoint.url, model }, jobs: { leaseSeconds: 5 } }, null, 2));
  const admin = (args, input) => run(process.execPath, ['src/admin.ts', ...args], app, { input });
  const tokens = {};
  await step('Create an account and tokens with the admin command', async () => {
    assert.equal((await admin(['create-user', 'ann', '--role', 'admin'], 'a long enough password\n')).code, 0);
    for (const role of ['requester', 'operator', 'auditor']) tokens[role] = client((await admin(['create-token', role, '--role', role])).stdout.trim());
  });
  await step('Doctor finds no problem', async () => {
    const { project } = await cli(['doctor']);
    return `${project.checks.filter((item) => item.status === 'pass').length} checks passed`;
  });
  const { requester, operator, auditor } = tokens;

  running = await start();
  await step('A run uses a read-only tool without approval', async () => {
    const { body, status } = await requester('/api/runs', { goal: 'Use the list files tool to list the files in the workspace, then say how many there are.' });
    assert.equal(status, 202, JSON.stringify(body));
    const done = await until(requester, body.id, 'succeeded');
    assert.ok(done.calls.some((call) => call.tool === 'workspace.list_files' && call.outcome?.status === 'ok'), JSON.stringify({ calls: done.calls, answer: done.answer }));
    return { steps: done.steps, answer: done.answer.slice(0, 200) };
  });

  const noteFile = join(app, 'data/workspace/note.txt');
  let chain;
  let ann;
  await step('A write waits, survives kill -9, and happens once after approval', async () => {
    const { body: run } = await requester('/api/runs', { goal: 'Use the write file tool to create a file named note.txt with the content hello' });
    await until(requester, run.id, 'waiting');
    assert.equal(existsSync(noteFile), false);
    await running.kill();
    running = await start();
    assert.match(running.log(), /did not shut down cleanly/);
    const { approvals } = (await operator('/api/approvals?status=pending')).body;
    assert.equal(approvals.length, 1);
    const [{ id, digest }] = approvals;
    assert.equal((await requester(`/api/approvals/${id}/decide`, { decision: 'approve', digest })).status, 403, 'a requester cannot approve');
    assert.equal((await operator(`/api/approvals/${id}/decide`, { decision: 'approve', digest })).status, 403, 'nor can a token, whatever its role');
    ann = await signIn('ann', 'a long enough password');
    assert.equal((await ann(`/api/approvals/${id}/decide`, { decision: 'approve', digest })).status, 200);
    const done = await until(operator, run.id, 'succeeded');
    assert.match(readFileSync(noteFile, 'utf8'), /hello/i);
    assert.equal((await ann(`/api/approvals/${id}/decide`, { decision: 'approve', digest })).status, 409, 'an approval cannot be reused');
    chain = done.correlationId;
    return { steps: done.steps, file: readFileSync(noteFile, 'utf8') };
  });
  await step('A refused write never happens', async () => {
    const { body: run } = await requester('/api/runs', { goal: 'Use the write file tool to create a file named refused.txt with the content hello' });
    await until(requester, run.id, 'waiting');
    // A model may ask again after a refusal. Refuse every time.
    for (let i = 0; i < 5; i++) {
      const { approvals } = (await operator('/api/approvals?status=pending')).body;
      for (const { id, digest } of approvals) assert.equal((await ann(`/api/approvals/${id}/decide`, { decision: 'deny', digest, note: 'Not allowed. Stop and say so.' })).status, 200);
      if ((await until(requester, run.id, 'waiting', 'succeeded')).status === 'succeeded') break;
    }
    assert.equal(existsSync(join(app, 'data/workspace/refused.txt')), false);
  });
  await step('The audit log links request, approval, tool and outcome', async () => {
    const { events } = (await auditor(`/api/audit?correlationId=${chain}`)).body;
    const actions = events.reverse().map((event) => `${event.action} ${event.outcome}`);
    for (const wanted of ['run.created success', 'tool.invoke pending', 'approval.approved success', 'tool.invoke success', 'run.finished success']) assert.ok(actions.includes(wanted), wanted);
    assert.equal((await requester('/api/audit')).status, 403);
    return actions;
  });
  await step('The Python client starts a run and reads its answer', async () => {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const token = (await admin(['create-token', 'python', '--role', 'requester'])).stdout.trim();
    const { code, output, stdout } = await run(python, [join(root, 'python/examples/run_goal.py'), 'Use the list files tool to list the files in the workspace, then name them.'], work, {
      env: { FORGE_URL: running.url, FORGE_TOKEN: token, PYTHONPATH: join(root, 'python'), PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(code, 0, output);
    return stdout.trim().slice(0, 200);
  });
  await step('A run that was thinking during kill -9 continues', async () => {
    const { body: run } = await requester('/api/runs', { goal: live ? 'Explain in two sentences why tides exist. Do not use tools.' : 'Answer slowly' });
    await until(requester, run.id, 'running');
    await sleep(300);
    await running.kill();
    running = await start();
    const done = await until(requester, run.id, 'succeeded');
    return done.answer.slice(0, 200);
  });
  await step('Cancelling stops a run', async () => {
    const { body: run } = await requester('/api/runs', { goal: live ? 'Write a long story about a lighthouse. Do not use tools.' : 'Answer slowly' });
    await until(requester, run.id, 'running');
    assert.equal((await requester(`/api/runs/${run.id}/cancel`, {})).body.status, 'cancelled');
    await sleep(500);
    assert.equal((await requester(`/api/runs/${run.id}`)).body.status, 'cancelled');
  });

  let before;
  await step('Back up while running', async () => {
    before = (await operator('/api/runs')).body.runs.map((run) => [run.id, run.status]);
    const backup = await cli(['backup', '--label', 'reference']);
    return `${backup.bytes} bytes`;
  });
  await step('A clean stop exits with 0', async () => {
    const { code } = await running.stop();
    assert.equal(code, 0);
    assert.equal(JSON.parse(readFileSync(join(app, 'data/app.lock.json'), 'utf8')).state, 'stopped');
  });
  await step('A damaged database is reported, and restoring the backup recovers it', async () => {
    const path = join(app, 'data/app.db');
    const fd = openSync(path, 'r+');
    writeSync(fd, Buffer.alloc(Math.min(65_536, statSync(path).size), 0x5a), 0, undefined, 0);
    closeSync(fd);
    const doctor = await forge(['doctor', '--json'], app);
    assert.equal(doctor.code, 4);
    await assert.rejects(start(), /The application ended/);
    assert.equal((await forge(['restore', 'latest'], app)).code, 3, 'never replaces a database without being told');
    const { previous } = await cli(['restore', 'latest', '--replace', '--yes']);
    assert.ok(existsSync(previous));
    running = await start();
    assert.deepEqual((await operator('/api/runs')).body.runs.map((run) => [run.id, run.status]), before);
    assert.ok((await auditor(`/api/audit?correlationId=${chain}`)).body.events.length >= 5);
    await running.stop();
  });
  await step('With no model server, a run fails clearly and the application stays up', async () => {
    running = await start({ FORGE_REFERENCE_HARNESS_MODELS__BASE_URL: 'http://127.0.0.1:9' });
    const { body: run } = await requester('/api/runs', { goal: 'Anything' });
    const done = await until(requester, run.id, 'failed');
    assert.equal(done.error.code, 'MODEL_UNREACHABLE');
    assert.equal((await fetch(`${running.url}/readyz`)).status, 200);
    await running.stop();
    return done.error.message;
  });
  await step('Release checks pass on a committed tree', async () => {
    writeFileSync(join(app, 'config/local.json'), JSON.stringify({ schemaVersion: 1, http: { port: 0 } }));
    await git(['add', '-A'], app);
    assert.equal((await git(['commit', '-qm', 'Reference harness'], app)).code, 0);
    const report = await cli(['release', '--check']);
    return `${report.checks.length} checks, none failed`;
  });
} catch {
  failed = true;
} finally {
  for (const child of children) child.kill('SIGKILL');
  endpoint.close();
  await sleep(200);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

const report = {
  what: NAME, ok: !failed, at: new Date().toISOString(), node: process.versions.node, platform: `${process.platform}-${process.arch}`,
  model: live ? `${model}, real inference with Ollama` : 'scripted endpoint, no inference', steps: evidence,
};
if (evidenceDir) {
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, `reference-harness-${live ? 'live' : 'scripted'}.json`), `${JSON.stringify(report, null, 2)}\n`);
}
console.log(`\n${failed ? 'FAILED' : 'Passed'}: ${evidence.length} steps, ${report.model}.`);
process.exit(failed ? 1 : 0);
