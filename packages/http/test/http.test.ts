import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ForgeError, currentContext } from '@forge-foundation/core';
import { HttpServer, type HttpServerOptions } from '@forge-foundation/http';
import { Policy } from '@forge-foundation/permissions';
import { tempDir, waitFor } from '@forge-foundation/testing';
import { z } from 'zod';

const policy = new Policy({ admin: { permissions: ['x:write'] } });

async function serve(t: TestContext, options: Partial<HttpServerOptions> = {}) {
  const server = new HttpServer({
    policy,
    authenticate: async (req) => {
      const who = req.headers['authorization'];
      if (who === 'cookie') return { principal: { id: 'c', kind: 'user', roles: ['admin'] }, csrfToken: 'csrf-token' };
      return who ? { principal: { id: who, kind: 'user', roles: who === 'admin' ? ['admin'] : [] } } : undefined;
    },
    routes: [
      { method: 'GET', path: '/open/:id', access: 'public', handler: ({ params, query }) => ({ json: { ...params, q: query.get('q'), cor: currentContext()?.correlationId } }) },
      { method: 'POST', path: '/echo', access: 'public', handler: async (c) => ({ json: await c.body(z.strictObject({ n: z.number() })) }) },
      { method: 'POST', path: '/write', access: { permission: 'x:write' }, handler: ({ principal }) => ({ json: { by: principal.id } }) },
      { method: 'GET', path: '/boom', access: 'public', handler: () => { throw new Error('/private/detail'); } },
      { method: 'GET', path: '/conflict', access: 'public', handler: () => { throw new ForgeError('X', 'busy', { category: 'conflict' }); } },
    ],
    ...options,
  });
  const url = await server.listen();
  t.after(() => server.close());
  return { server, url };
}

/** fetch() does not allow setting Host, so this goes one level down. */
const raw = (url: string, options: { method?: string; path?: string; headers?: Record<string, string> }) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const { hostname, port } = new URL(url);
    const req = request({ hostname, port, path: '/open/1', ...options }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject).end();
  });

test('routing, parameters, correlation and safe headers', async (t) => {
  const { url } = await serve(t);
  const response = await fetch(`${url}/open/a%2Fb?q=1`, { headers: { 'x-correlation-id': 'cor_12345678' } });
  assert.deepEqual(await response.json(), { id: 'a/b', q: '1', cor: 'cor_12345678' });
  assert.equal(response.headers.get('x-correlation-id'), 'cor_12345678');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy')!, /default-src 'self'/);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${url}/none`)).status, 404);
  assert.equal((await fetch(`${url}/open/1`, { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(`${url}/open/1`, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(`${url}/open/%E0%A4%A`)).status, 404);
});

test('authentication and permission are enforced before the handler', async (t) => {
  const { url } = await serve(t);
  const write = (authorization?: string, extra = {}) => fetch(`${url}/write`, { method: 'POST', headers: { ...(authorization ? { authorization } : {}), ...extra } });
  assert.equal((await write()).status, 401);
  assert.equal((await write('bob')).status, 403);
  assert.deepEqual(await (await write('admin')).json(), { by: 'admin' });
  assert.equal((await write('cookie')).status, 403, 'a cookie alone cannot change state');
  assert.equal((await write('cookie', { 'x-forge-csrf': 'wrong' })).status, 403);
  assert.equal((await write('cookie', { 'x-forge-csrf': 'csrf-token' })).status, 200);
});

test('other hosts and other origins are refused', async (t) => {
  const { url } = await serve(t);
  const { host } = new URL(url);
  assert.equal((await raw(url, { headers: { host: 'evil.example' } })).status, 403, 'DNS rebinding');
  assert.equal((await raw(url, { headers: { host: '127.0.0.1.evil.example' } })).status, 403);
  // "localhost" can lead to another program on [::1], so pages move to the proper address and changes are refused.
  for (const name of ['localhost', '[::1]']) {
    const host = `${name}:${new URL(url).port}`;
    const moved = await raw(url, { path: '//elsewhere.example/a?b=c', headers: { host } });
    assert.deepEqual([moved.status, moved.headers['location']], [307, `${url}/a?b=c`]);
    assert.equal((await raw(url, { method: 'POST', headers: { host } })).status, 403);
  }
  const post = (headers: Record<string, string>) => raw(url, { method: 'POST', path: '/write', headers: { host, authorization: 'admin', ...headers } });
  assert.equal((await post({ origin: 'http://evil.example' })).status, 403);
  assert.equal((await post({ origin: 'null' })).status, 403);
  assert.equal((await post({ origin: 'http://127.0.0.1:1' })).status, 403, 'another local port is another site');
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post({ origin: `http://${host}` })).status, 200);
});

test('unsafe setups fail at construction', () => {
  const route = { method: 'GET', path: '/a', handler: () => {} } as const;
  assert.throws(() => new HttpServer({ routes: [{ ...route, access: 'authenticated' }] }), { code: 'ROUTE_UNPROTECTED' });
  assert.throws(() => new HttpServer({ routes: [{ ...route, access: { permission: 'a' } }], authenticate: async () => undefined }), { code: 'ROUTE_UNPROTECTED' });
  assert.throws(() => new HttpServer({ routes: [], host: '0.0.0.0' }), { code: 'HTTP_HOSTS_REQUIRED' });
  assert.throws(() => new HttpServer({ routes: [{ ...route, access: 'public' }, { ...route, access: 'public' }] }), { code: 'ROUTE_DUPLICATE' });
});

test('bodies are typed, validated and limited', async (t) => {
  const { url } = await serve(t, { maxBodyBytes: 100 });
  const send = (body: string, type = 'application/json') => fetch(`${url}/echo`, { method: 'POST', body, headers: { 'content-type': type } });
  assert.deepEqual(await (await send('{"n":1}')).json(), { n: 1 });
  assert.equal((await send('{"n":1}', 'text/plain')).status, 400, 'forms from other sites cannot send JSON');
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('{"n":"x"}')).status, 400);
  assert.equal((await send(`{"n":1,"x":"${'y'.repeat(200)}"}`)).status, 413);
});

test('internal errors reveal nothing; expected ones map to a status', async (t) => {
  const { url } = await serve(t);
  const boom = await fetch(`${url}/boom`);
  assert.equal(boom.status, 500);
  assert.ok(!(await boom.text()).includes('private'));
  assert.equal((await fetch(`${url}/conflict`)).status, 409);
});

test('static files stay inside their folder', async (t) => {
  const dir = tempDir(t);
  const staticDir = join(dir, 'public');
  mkdirSync(staticDir);
  writeFileSync(join(staticDir, 'index.html'), '<h1>hi</h1>');
  writeFileSync(join(staticDir, '.env'), 'SECRET=1');
  writeFileSync(join(dir, 'secret.txt'), 'SECRET=2');
  if (process.platform !== 'win32') symlinkSync(join(dir, 'secret.txt'), join(staticDir, 'link.txt'));
  const { url } = await serve(t, { staticDir });
  assert.equal(await (await fetch(url)).text(), '<h1>hi</h1>');
  for (const path of ['/.env', '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/link.txt', '/%00', '/sub/']) {
    const { status, body } = await raw(url, { path });
    assert.equal(status, 404, path);
    assert.ok(!body.includes('SECRET'), path);
  }
});

test('event streams deliver, notice disconnects, and end on shutdown', async (t) => {
  let aborted = 0;
  const { server, url } = await serve(t, {
    routes: [{ method: 'GET', path: '/s', access: 'public', handler: async (c) => {
      const stream = c.events();
      await stream.send('tick', { text: 'line\nbreak' });
      await new Promise<void>((resolve) => c.signal.addEventListener('abort', () => (aborted++, resolve())));
      stream.close();
    } }],
  });
  const controller = new AbortController();
  const response = await fetch(`${url}/s`, { signal: controller.signal });
  const chunk = await response.body!.getReader().read();
  assert.equal(new TextDecoder().decode(chunk.value), 'event: tick\ndata: {"text":"line\\nbreak"}\n\n');
  controller.abort();
  await waitFor(() => aborted === 1);
  const open = await fetch(`${url}/s`);
  await server.close();
  await open.text();
  assert.equal(aborted, 2);
});

test('a taken port is an error, or falls back when allowed', async (t) => {
  const { url } = await serve(t);
  const port = Number(new URL(url).port);
  await assert.rejects(new HttpServer({ routes: [], port }).listen(), { code: 'PORT_IN_USE' });
  const other = await serve(t, { port, portFallback: true });
  assert.notEqual(other.url, url);
});

test('visitors who leave do not keep files open', { skip: !existsSync('/dev/fd') && 'this system does not list open files' }, async (t) => {
  const staticDir = tempDir(t);
  writeFileSync(join(staticDir, 'big.js'), 'x'.repeat(2_000_000));
  const { url } = await serve(t, { staticDir });
  const open = () => readdirSync('/dev/fd').length;
  const before = open();
  const get = 'GET /big.js HTTP/1.1\r\nHost: ' + new URL(url).host + '\r\n\r\n';
  await Promise.all(Array.from({ length: 20 }, () => new Promise<void>((done) => {
    const socket = connect(Number(new URL(url).port), '127.0.0.1', () => socket.write(get.repeat(8)));
    socket.once('data', () => (socket.destroy(), done()));
  })));
  await waitFor(() => open() <= before + 2, { what: 'files to be closed' });
  assert.equal((await (await fetch(`${url}/big.js`)).text()).length, 2_000_000, 'a visitor who stays gets the whole file');
});
