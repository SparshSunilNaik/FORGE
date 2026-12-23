import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadAssets } from '@forge-foundation/project';
import type { Capability } from '../web/api.ts';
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
