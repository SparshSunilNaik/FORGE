import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { APPROVAL_STATUSES } from '@forge-foundation/approvals';
import { JOB_STATUSES } from '@forge-foundation/jobs';
import { RELEASE_CHECKS, loadAssets } from '@forge-foundation/project';
import type { Capability } from '../web/api.ts';
import { checkHelp, eventTitle, statusMeaning } from '../web/explain.ts';
import { EDGE, PLAN, levelOf, needsOf, overlap, usersOf } from '../web/plan.ts';

const registry = [...loadAssets(join(import.meta.dirname, '../../cli/assets')).capabilities.values()] as unknown as Capability[];
const ids = registry.map((item) => item.id);

test('every capability has its place in the assembly, and nothing else has one', () => {
  assert.deepEqual(Object.keys(PLAN).sort(), [...ids].sort());
  for (const [id, { x, y, w, d }] of Object.entries(PLAN)) assert.ok(x >= 0 && y >= 0 && x + w <= EDGE && y + d <= EDGE, `${id} hangs over the edge`);
});

test('a part stands above exactly what it needs', () => {
  for (const upper of registry) {
    const needs = needsOf(registry, upper.id);
    for (const name of upper.requires) assert.ok(overlap(PLAN[upper.id]!, PLAN[name]!), `${upper.id} needs ${name} but does not stand above it`);
    for (const lower of ids.filter((id) => levelOf(registry, id) < levelOf(registry, upper.id))) {
      if (overlap(PLAN[upper.id]!, PLAN[lower]!)) assert.ok(needs.has(lower), `${upper.id} stands above ${lower} but does not need it`);
    }
    for (const beside of ids.filter((id) => id !== upper.id && levelOf(registry, id) === levelOf(registry, upper.id))) assert.equal(overlap(PLAN[upper.id]!, PLAN[beside]!), undefined, `${upper.id} and ${beside} are in one place`);
  }
});

test('needs and users are two sides of one relation', () => {
  for (const id of ids) for (const other of ids) assert.equal(needsOf(registry, id).has(other), usersOf(registry, other).has(id), `${id} and ${other}`);
  assert.deepEqual([...needsOf(registry, 'mcp')].sort(), ['approvals', 'audit', 'foundation', 'permissions', 'storage', 'tools']);
});

test('everything that the engine reports has an explanation', () => {
  const source = (path: string) => readFileSync(join(import.meta.dirname, '../../..', path), 'utf8');
  const doctor = [...source('packages/project/src/doctor.ts').matchAll(/(?:check|add)\('([a-z-]+)', '/g)].map((match) => match[1]!);
  assert.ok(doctor.length > 12);
  assert.deepEqual(doctor.filter((id) => !checkHelp(id, 'doctor')), []);
  assert.deepEqual(RELEASE_CHECKS.filter(([id]) => !checkHelp(id, 'release')), []);
  // The same word for two different things: the version of FORGE, and that of the project.
  assert.notDeepEqual(checkHelp('version', 'release'), checkHelp('version', 'doctor'));
  assert.deepEqual([...APPROVAL_STATUSES, ...JOB_STATUSES, 'waiting', 'success', 'failure', 'denied', 'pending'].filter((status) => !statusMeaning(status)), []);
  const events = [...source('packages/auth/src/service.ts').matchAll(/#emit\(\{ type: '([a-z_.]+)'/g)].map((match) => match[1]!);
  assert.deepEqual([...events, ...APPROVAL_STATUSES.map((status) => `approval.${status}`)].filter((name) => eventTitle(name) === name), []);
  assert.equal(eventTitle('my.own_event'), 'my.own_event');
});
