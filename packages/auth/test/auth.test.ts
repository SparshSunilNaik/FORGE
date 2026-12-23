import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  AuthService, LocalAccess, authMigrations, hashPassword, needsRehash, parseCookies, requestAuthenticator, serializeCookie, sessionCookieName, verifyPassword, type AuthEvent,
} from '@forge-foundation/auth';
import { Policy } from '@forge-foundation/permissions';
import { ManualClock, tempDir, testDatabase } from '@forge-foundation/testing';

// Low cost keeps tests fast; one test below checks the real default.
const passwordCost = { N: 1024, r: 8, p: 1 };
const policy = new Policy({ user: { permissions: ['a:b'] }, admin: { permissions: ['*'] } });
const PASSWORD = 'correct horse battery';

async function setup(t: TestContext) {
  const db = testDatabase(t, [authMigrations]);
  const clock = new ManualClock();
  const events: AuthEvent[] = [];
  const auth = new AuthService({ db, policy, clock, passwordCost });
  auth.events.on('auth', ({ payload }) => void events.push(payload));
  const ann = await auth.createUser({ username: 'ann', password: PASSWORD, roles: ['user'] });
  return { db, clock, auth, ann, events };
}

test('the default password cost follows OWASP and verifies', async () => {
  const hash = await hashPassword(PASSWORD);
  assert.match(hash, /^scrypt\$131072\$8\$1\$/);
  assert.ok(await verifyPassword(PASSWORD, hash));
  assert.ok(!(await verifyPassword(`${PASSWORD}x`, hash)));
  assert.ok(needsRehash(await hashPassword(PASSWORD, passwordCost)));
  assert.ok(!(await verifyPassword(PASSWORD, 'scrypt$99999999999$8$1$aa$bb')), 'absurd costs are refused');
  assert.ok(!(await verifyPassword(PASSWORD, 'plaintext')));
});

test('no usable secret is stored', async (t) => {
  const { db, auth } = await setup(t);
  const session = await auth.login({ username: 'ann', password: PASSWORD });
  const { token } = await auth.createToken({ name: 'ci', roles: ['user'] });
  const dump = JSON.stringify(['forge_users', 'forge_sessions', 'forge_api_tokens'].flatMap((table) => db.all(`SELECT * FROM ${table}`)));
  for (const secret of [PASSWORD, session.token.reveal(), token.reveal(), token.reveal().split('_')[2]!]) assert.ok(!dump.includes(secret));
});

test('login refuses wrong passwords and unknown names in the same way', async (t) => {
  const { auth } = await setup(t);
  const messages: string[] = [];
  for (const input of [{ username: 'ann', password: 'wrong password!' }, { username: 'nobody', password: PASSWORD }]) {
    await assert.rejects(auth.login(input), (error: Error) => (messages.push(error.message), true));
  }
  assert.equal(messages[0], messages[1]);
});

test('session fixation: a token from before login is never authenticated', async (t) => {
  const { auth } = await setup(t);
  const planted = 'attacker-chosen-token';
  const session = await auth.login({ username: 'ann', password: PASSWORD, previousToken: planted });
  assert.notEqual(session.token.reveal(), planted);
  assert.equal(await auth.authenticateSession(planted), undefined);
  const second = await auth.login({ username: 'ann', password: PASSWORD, previousToken: session.token.reveal() });
  assert.equal(await auth.authenticateSession(session.token.reveal()), undefined, 'the previous session ends');
  assert.ok(await auth.authenticateSession(second.token.reveal()));
});

test('sessions end by logout, idleness, age, and changes to the account', async (t) => {
  const { auth, clock, ann } = await setup(t);
  const login = async () => (await auth.login({ username: 'ANN', password: PASSWORD })).token.reveal();
  const alive = async (token: string) => (await auth.authenticateSession(token)) !== undefined;
  const a = await login();
  await auth.logout(a);
  assert.ok(!(await alive(a)));
  const b = await login();
  clock.advance(11 * 3_600_000);
  assert.ok(await alive(b));
  clock.advance(13 * 3_600_000);
  assert.ok(!(await alive(b)), 'idle');
  const c = await login();
  for (let i = 0; i < 15; i++) {
    clock.advance(11 * 3_600_000);
    await alive(c);
  }
  clock.advance(11 * 3_600_000);
  assert.ok(!(await alive(c)), 'absolute limit despite activity');
  const d = await login();
  await auth.updateUser(ann.id, { roles: [] });
  assert.ok(!(await alive(d)), 'role change');
  const e = await login();
  await auth.updateUser(ann.id, { disabled: true });
  assert.ok(!(await alive(e)), 'disabled');
  await assert.rejects(login(), { code: 'LOGIN_FAILED' });
});

test('repeated failures lock the name for a growing time, even against the right password', async (t) => {
  const { auth, clock, events } = await setup(t);
  const fail = () => assert.rejects(auth.login({ username: 'ann', password: 'wrong password!' }));
  for (let i = 0; i < 5; i++) await fail();
  await assert.rejects(auth.login({ username: 'ann', password: PASSWORD }), { code: 'LOGIN_FAILED' });
  assert.equal(events.at(-1)!.type, 'auth.login_locked');
  clock.advance(30_001);
  await fail();
  clock.advance(30_001);
  await assert.rejects(auth.login({ username: 'ann', password: PASSWORD }), { code: 'LOGIN_FAILED' }, 'the second lock is longer');
  clock.advance(30_001);
  assert.ok(await auth.login({ username: 'ann', password: PASSWORD }));
});

test('API tokens: scope, expiry, revocation, rotation and tampering', async (t) => {
  const { auth, clock } = await setup(t);
  const { token, info } = await auth.createToken({ name: 'ci', roles: ['admin'], scope: ['a:b'], ttlMs: 10_000 });
  const plain = token.reveal();
  const principal = await auth.authenticateToken(plain);
  assert.equal(principal?.kind, 'service');
  assert.ok(policy.can(principal!, 'a:b') && !policy.can(principal!, 'c:d'));
  for (const bad of ['', 'fgt_', `${plain}x`, plain.slice(0, -1) + (plain.endsWith('A') ? 'B' : 'A'), plain.replace(info.id, '000000000000')]) {
    assert.equal(await auth.authenticateToken(bad), undefined);
  }
  const next = await auth.rotateToken(info.id, { graceMs: 1000 });
  assert.ok(await auth.authenticateToken(plain), 'inside the grace period');
  clock.advance(1001);
  assert.equal(await auth.authenticateToken(plain), undefined);
  assert.ok(await auth.authenticateToken(next.token.reveal()));
  await assert.rejects(auth.rotateToken(info.id), { code: 'TOKEN_REVOKED' });
  clock.advance(10_000);
  assert.equal(await auth.authenticateToken(next.token.reveal()), undefined, 'expired');
  const other = await auth.createToken({ name: 'x', roles: [] });
  await auth.revokeToken(other.info.id);
  assert.equal(await auth.authenticateToken(other.token.reveal()), undefined);
  await assert.rejects(auth.createToken({ name: 'x', roles: ['superuser'] }), { code: 'ROLE_UNKNOWN' });
});

test('revoking a rotating token ends its grace period', async (t) => {
  const { auth } = await setup(t);
  const { token, info } = await auth.createToken({ name: 'ci', roles: [] });
  await auth.rotateToken(info.id, { graceMs: 3_600_000 });
  await auth.revokeToken(info.id);
  assert.equal(await auth.authenticateToken(token.reveal()), undefined);
});

test('a bad bearer token does not fall back to a valid cookie', async (t) => {
  const { auth } = await setup(t);
  const { token } = await auth.login({ username: 'ann', password: PASSWORD });
  const authenticate = requestAuthenticator(auth, 'sid');
  const cookie = `sid=${token.reveal()}`;
  assert.ok((await authenticate({ headers: { cookie } }))?.csrfToken);
  assert.equal(await authenticate({ headers: { cookie, authorization: 'Bearer nope' } }), undefined);
  assert.equal(await authenticate({ headers: {} }), undefined);
});

test('a session is accepted from a header only, and is no API token', async (t) => {
  const { auth } = await setup(t);
  const { token } = await auth.login({ username: 'ann', password: PASSWORD, bearer: true });
  const authenticate = requestAuthenticator(auth);
  // A session from a cookie may be known to other servers, so it never works in the header, with or without the prefix.
  const old = (await auth.login({ username: 'ann', password: PASSWORD })).token.reveal();
  for (const value of [old, `fgs_${old}`]) assert.equal(await authenticate({ headers: { authorization: `Bearer ${value}` } }), undefined);
  const identity = await authenticate({ headers: { authorization: `Bearer ${token.reveal()}` } });
  assert.deepEqual([identity?.principal.kind, identity?.principal.token, identity?.csrfToken], ['user', undefined, undefined]);
  for (const name of ['sid', sessionCookieName('demo', false), sessionCookieName('demo', true)]) assert.equal(await authenticate({ headers: { cookie: `${name}=${token.reveal()}` } }), undefined, 'a cookie authorizes nothing');
  const api = await auth.createToken({ name: 'ci', roles: ['user'] });
  assert.equal((await authenticate({ headers: { authorization: `Bearer ${api.token.reveal()}` } }))?.principal.kind, 'service');
  assert.equal(await authenticate({ headers: { authorization: 'Bearer nope', cookie: `sid=${token.reveal()}` } }), undefined);
  // An application that still uses a cookie does not get a second way in.
  assert.equal(await requestAuthenticator(auth, 'sid')({ headers: { authorization: `Bearer ${token.reveal()}` } }), undefined);
  await auth.logout(token.reveal());
  assert.equal(await authenticate({ headers: { authorization: `Bearer ${token.reveal()}` } }), undefined);
});

test('weak passwords, odd names, duplicates and unknown roles are refused', async (t) => {
  const { auth } = await setup(t);
  const user = { username: 'bob', password: PASSWORD, roles: ['user'] };
  await assert.rejects(auth.createUser({ ...user, password: 'short' }), { code: 'PASSWORD_RULES' });
  await assert.rejects(auth.createUser({ ...user, username: 'a b' }), { code: 'USERNAME_INVALID' });
  await assert.rejects(auth.createUser({ ...user, username: 'Ann' }), { code: 'USERNAME_TAKEN' });
  await assert.rejects(auth.createUser({ ...user, roles: ['root'] }), { code: 'ROLE_UNKNOWN' });
});

test('cookies are strict by construction', () => {
  assert.equal(serializeCookie(sessionCookieName('my app', true), 'v', { secure: true }), '__Host-forge_my_app=v; Path=/; HttpOnly; SameSite=Strict; Secure');
  assert.throws(() => serializeCookie('a', 'x; Domain=evil', { secure: true }), { code: 'COOKIE_INVALID' });
  assert.deepEqual([...parseCookies('a=1; b=x=y; a=2; junk')], [['a', '1'], ['b', 'x=y']]);
});

test('local access: only the launch link opens the application, across restarts', async (t) => {
  const file = join(tempDir(t), 'state', 'access.key');
  const access = new LocalAccess({ file, app: 'demo' });
  const link = new URL(access.launchUrl('http://127.0.0.1:1234'));
  const cookie = access.redeem(link.searchParams.get('access')!)!.split(';')[0]!;
  assert.equal(access.redeem('wrong'), undefined);
  assert.equal(await access.authenticate({ headers: {} }), undefined);
  assert.equal(await access.authenticate({ headers: { cookie: `${access.cookieName}=${link.searchParams.get('access')}` } }), undefined, 'the link value is not the cookie value');
  assert.equal((await access.authenticate({ headers: { cookie } }))?.principal.id, 'user:local');
  const restarted = new LocalAccess({ file, app: 'demo' });
  assert.ok(await restarted.authenticate({ headers: { cookie } }));
  assert.equal(restarted.redeem(link.searchParams.get('access')!), undefined, 'a link ends with the application');
  assert.ok(!cookie.includes(readFileSync(file, 'utf8')));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('local access: the page gets a key for its header, and a cookie does nothing there', async (t) => {
  const file = join(tempDir(t), 'access.key');
  const access = new LocalAccess({ file, app: 'demo' });
  const given = new URL(access.launchUrl('http://127.0.0.1:1234')).searchParams.get('access')!;
  const key = access.exchange(given)!;
  assert.equal(access.exchange('wrong'), undefined);
  assert.equal(existsSync(file), false, 'nothing is stored');
  assert.equal(await new LocalAccess({ file, app: 'demo' }).authenticateHeader({ headers: { authorization: `Bearer ${key}` } }), undefined, 'a key ends with the application');
  assert.notEqual(key, given);
  assert.equal((await access.authenticateHeader({ headers: { authorization: `Bearer ${key}` } }))?.principal.id, 'user:local');
  for (const headers of [{}, { authorization: `Bearer ${given}` }, { cookie: access.redeem(given)! }, { cookie: `${access.cookieName}=${key}` }]) assert.equal(await access.authenticateHeader({ headers }), undefined, JSON.stringify(headers));
});

test('current authority follows the account, not the moment work began', async (t) => {
  const { auth, ann } = await setup(t);
  assert.deepEqual((await auth.currentPrincipal(ann))?.roles, ['user']);
  await auth.updateUser(ann.id, { disabled: true });
  assert.equal(await auth.currentPrincipal(ann), undefined);
  const { token, info } = await auth.createToken({ name: 'x', roles: ['admin'], scope: ['a:b'] });
  const who = (await auth.authenticateToken(token.reveal()))!;
  assert.deepEqual((await auth.currentPrincipal(who))?.scope, ['a:b']);
  const next = await auth.rotateToken(info.id);
  assert.deepEqual((await auth.currentPrincipal(who))?.scope, ['a:b'], 'a rotated token still stands for the same work');
  await auth.revokeToken(next.info.id);
  assert.equal(await auth.currentPrincipal(who), undefined);
});

test('a token for a person stays within its scope and within the person', async (t) => {
  const { auth, ann } = await setup(t);
  await auth.updateUser(ann.id, { roles: ['user', 'admin'] });
  const { token } = await auth.createToken({ name: 'script', userId: ann.id, roles: ['admin'], scope: ['a:b'] });
  const who = (await auth.authenticateToken(token.reveal()))!;
  assert.deepEqual([who.id, who.kind, typeof who.token], [ann.id, 'user', 'string']);
  const later = (await auth.currentPrincipal(who))!;
  assert.deepEqual([policy.can(later, 'a:b'), policy.can(later, 'x:y')], [true, false], 'later work has the scope of the token');
  await auth.updateUser(ann.id, { roles: ['user'] });
  assert.deepEqual((await auth.authenticateToken(token.reveal()))!.roles, []);
  await assert.rejects(auth.createToken({ name: 'x', userId: ann.id, roles: ['admin'] }), { code: 'TOKEN_EXCEEDS_USER' });
  await auth.updateUser(ann.id, { disabled: true });
  assert.equal(await auth.authenticateToken(token.reveal()), undefined);
  assert.equal(await auth.currentPrincipal(who), undefined);
});

test('guessing in parallel does not get around the lock', async (t) => {
  const { auth, events } = await setup(t);
  const guesses = [...Array.from({ length: 39 }, (_, i) => `wrong password ${i}`), PASSWORD];
  const results = await Promise.allSettled(guesses.map((password) => auth.login({ username: 'ann', password })));
  assert.ok(results.every((result) => result.status === 'rejected'));
  assert.equal(events.filter((event) => event.type === 'auth.login_failed').length, 5, 'only the allowed number was checked');
});

test('changes to an account win over a login or another change that is under way', async (t) => {
  const { db, clock, auth, ann } = await setup(t);
  const login = auth.login({ username: 'ann', password: PASSWORD }).catch(() => undefined);
  await auth.updateUser(ann.id, { disabled: true, roles: [] });
  const session = await login;
  assert.equal(session && (await auth.authenticateSession(session.token.reveal())), undefined);

  await auth.updateUser(ann.id, { disabled: false, roles: ['admin'] });
  const password = auth.updateUser(ann.id, { password: 'another good password' });
  await auth.updateUser(ann.id, { disabled: true, roles: ['user'] });
  await password;
  const { roles, disabled } = await auth.getUser(ann.id);
  assert.deepEqual([roles, disabled], [['user'], true]);

  // Checking the old password takes long, so the new one is in place before that ends.
  const slow = new AuthService({ db, policy, clock, passwordCost: { N: 65_536, r: 8, p: 1 } });
  await slow.updateUser(ann.id, { disabled: false, password: 'an old good password' });
  const late = auth.login({ username: 'ann', password: 'an old good password' });
  await auth.updateUser(ann.id, { password: 'the new good password' });
  await assert.rejects(late, { code: 'LOGIN_FAILED' });
  assert.ok(await auth.login({ username: 'ann', password: 'the new good password' }));
});
