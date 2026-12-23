import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Policy, delegate, describePrincipal, ownerOf, permissionMatches, type Principal } from '@forge-foundation/permissions';

const policy = new Policy({
  viewer: { permissions: ['runs:read@own', 'tools:list'] },
  operator: { permissions: ['runs:read', 'approvals:decide', 'files:*'], inherits: ['viewer'] },
  admin: { permissions: ['*'] },
});
const user = (id: string, ...roles: string[]): Principal => ({ id, kind: 'user', roles });

test('patterns match whole segments only', () => {
  const cases: Array<[string, string, boolean]> = [
    ['files:read', 'files:read', true], ['files:read', 'files:read:x', false], ['files:*', 'files:read:x', true], ['files:*', 'files', false],
    ['*:read', 'files:read', true], ['*:read', 'files:write', false], ['*', 'a:b:c', true], ['file:*', 'files:read', false], ['a:*:c', 'a:b:c', true], ['a:*:c', 'a:b:d', false],
  ];
  for (const [pattern, permission, expected] of cases) assert.equal(permissionMatches(pattern, permission), expected, `${pattern} ${permission}`);
});

test('roles grant, inherit, and everything else is denied', () => {
  assert.ok(policy.can(user('u', 'operator'), 'tools:list'));
  assert.ok(!policy.can(user('u', 'viewer'), 'approvals:decide'));
  assert.ok(!policy.can(user('u'), 'tools:list'));
  assert.ok(!policy.can(user('u', 'ghost', 'constructor', '__proto__'), 'tools:list'));
  assert.throws(() => policy.require(user('u'), 'tools:list'), { code: 'FORBIDDEN', category: 'forbidden' });
});

test('asking for a wildcard is never allowed, even for an administrator', () => {
  assert.ok(!policy.can(user('u', 'admin'), 'files:*'));
  assert.ok(!policy.can(user('u', 'admin'), 'runs:read@own'));
});

test('ownership: a user reads their own resources and not another user’s', () => {
  const ann = user('ann', 'viewer');
  assert.ok(policy.can(ann, 'runs:read', { ownerId: 'ann' }));
  assert.ok(!policy.can(ann, 'runs:read', { ownerId: 'bob' }));
  assert.ok(!policy.can(ann, 'runs:read'), 'an unknown owner is not the caller');
  assert.ok(policy.can(user('op', 'operator'), 'runs:read', { ownerId: 'bob' }));
});

test('a delegate can never exceed its scope or the person behind it', () => {
  const op = user('op', 'operator');
  const agent = delegate(op, { id: 'agent:1', scope: ['files:read', 'secrets:read'] });
  assert.ok(policy.can(agent, 'files:read'));
  assert.ok(!policy.can(agent, 'files:write'), 'outside scope');
  assert.ok(!policy.can(agent, 'secrets:read'), 'the parent lacks it');
  const nested = delegate(agent, { id: 'agent:2', scope: ['*'] });
  assert.ok(policy.can(nested, 'files:read'));
  assert.ok(!policy.can(nested, 'files:write'), 'delegating again does not widen');
  assert.equal(ownerOf(nested), 'op');
  assert.deepEqual(describePrincipal(nested), { id: 'agent:2', kind: 'agent', onBehalfOf: 'op' });
  // Claiming roles directly does not help, because the chain is checked first.
  assert.ok(!policy.can({ ...agent, roles: ['admin'] }, 'files:write'));
});

test('a scoped token is limited even when its role is broad', () => {
  const token: Principal = { id: 'svc', kind: 'service', roles: ['admin'], scope: ['runs:read'] };
  assert.ok(policy.can(token, 'runs:read'));
  assert.ok(!policy.can(token, 'files:read'));
});

test('invalid definitions fail when the policy is built', () => {
  assert.throws(() => new Policy({ a: { permissions: ['x'], inherits: ['b'] } }), { code: 'ROLE_UNKNOWN' });
  assert.throws(() => new Policy({ a: { permissions: [], inherits: ['b'] }, b: { permissions: [], inherits: ['a'] } }), { code: 'ROLE_CYCLE' });
  assert.throws(() => new Policy({ a: { permissions: ['bad permission'] } }), { code: 'PERMISSION_INVALID' });
});
