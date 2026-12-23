import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { Auth, sessionCookieName } from '@forge-foundation/auth';
import { Audit } from '@forge-foundation/audit';
import { tempDir } from '@forge-foundation/testing';
import { ENV_PREFIX } from '../src/forge/index.ts';
import { start } from './harness.ts';

const password = 'correct horse battery';

test('signing in with a password gives a session that no other server receives', async (t) => {
  const { app, url } = await start(t, []);
  await app.get(Auth).createUser({ username: 'ann', password, roles: ['admin'] });
  const login = (body: object) => fetch(`${url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await login({ username: 'ann', password: 'wrong password' })).status, 401);
  const response = await login({ username: 'ann', password });
  assert.equal(response.headers.get('set-cookie'), null, 'browsers would send a cookie to every port of this computer');
  const { token } = (await response.json()) as { token: string };
  const session = (headers: Record<string, string>) => fetch(`${url}/api/session`, { headers });
  for (const cookie of [token, `session=${token}`, `${sessionCookieName(app.name, false)}=${token}`]) assert.equal((await session({ cookie })).status, 401, 'a cookie authorizes nothing');
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await session(headers)).status, 200);
  assert.equal((await fetch(`${url}/api/logout`, { method: 'POST', headers: { ...headers, origin: 'http://127.0.0.1:9' } })).status, 403, 'a page of another server');
  assert.equal((await fetch(`${url}/api/logout`, { method: 'POST', headers })).status, 204);
  assert.equal((await session(headers)).status, 401);
  const actions = (await app.get(Audit).query()).events.map((event) => event.action);
  assert.ok(['auth.login_failed', 'auth.login_succeeded', 'auth.logout'].every((action) => actions.includes(action)));
});

test('the admin command manages accounts and tokens', (t) => {
  const dataDir = tempDir(t);
  const admin = (args: string[], input = '') =>
    spawnSync(process.execPath, ['src/admin.ts', ...args], { cwd: join(import.meta.dirname, '..'), input, encoding: 'utf8', env: { ...process.env, [`${ENV_PREFIX}APP__DATA_DIR`]: dataDir } });
  assert.equal(admin(['create-user', 'ann', '--role', 'operator'], `${password}\n`).status, 0);
  assert.match(admin(['users']).stdout, /ann\toperator/);
  assert.match(admin(['create-user', 'ben', '--role', 'king'], `${password}\n`).stderr, /no role "king"/);
  assert.match(admin(['create-user', 'ben', '--role', 'operator'], 'short\n').stderr, /password/i);
  assert.match(admin(['create-token', 'ci', '--role', 'requester']).stdout, /^fgt_/);
  assert.match(admin(['nonsense']).stderr, /no command/);
});
