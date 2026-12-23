import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuditLog, auditMigrations } from '@forge-foundation/audit';
import { runWithContext } from '@forge-foundation/core';
import { ManualClock, testDatabase } from '@forge-foundation/testing';

const actor = { id: 'u1', kind: 'user' as const };

test('events are structured, correlated and redacted', async (t) => {
  const audit = new AuditLog({ db: testDatabase(t, [auditMigrations]), redactKeys: ['prompt'] });
  runWithContext({ correlationId: 'cor_1' }, () =>
    audit.record({
      actor, action: 'model.chat', outcome: 'success', resource: { type: 'model', id: 'm' }, permission: { name: 'model:chat', reason: 'role user' },
      metadata: { prompt: 'my private diary', password: 'hunter2', note: 'Bearer abcdefghijklmnop', long: 'x'.repeat(5000), n: 1 },
    }),
  );
  const { events } = await audit.query({ correlationId: 'cor_1' });
  assert.equal(events.length, 1);
  const text = JSON.stringify(events[0]);
  for (const leak of ['diary', 'hunter2', 'abcdefghijklmnop']) assert.ok(!text.includes(leak));
  assert.ok(text.length < 2000);
  assert.deepEqual([events[0]!.metadata['n'], events[0]!.permission?.name, events[0]!.resource], [1, 'model:chat', { type: 'model', id: 'm' }]);
});

test('events cannot be edited, and malformed ones are refused', (t) => {
  const db = testDatabase(t, [auditMigrations]);
  const audit = new AuditLog({ db });
  audit.record({ actor, action: 'a.b', outcome: 'denied' });
  assert.throws(() => db.run("UPDATE forge_audit_events SET outcome = 'success'"), /cannot be changed/);
  assert.throws(() => audit.record({ actor, action: 'Not An Action', outcome: 'success' }), { code: 'VALIDATION_FAILED' });
});

test('paging covers every event once, newest first, within one millisecond', async (t) => {
  const audit = new AuditLog({ db: testDatabase(t, [auditMigrations]), clock: new ManualClock() });
  for (let i = 0; i < 25; i++) audit.record({ actor, action: 'a.b', outcome: 'success', metadata: { i } });
  const seen: unknown[] = [];
  let cursor: string | undefined;
  do {
    const page = await audit.query({ limit: 10, ...(cursor ? { cursor } : {}) });
    seen.push(...page.events.map((event) => event.metadata['i']));
    cursor = page.next;
  } while (cursor);
  assert.deepEqual(seen, Array.from({ length: 25 }, (_, i) => 24 - i));
  await assert.rejects(audit.query({ cursor: "1' OR 1=1" }), { code: 'CURSOR_INVALID' });
});

test('retention deletes by age and records that it did', async (t) => {
  const clock = new ManualClock();
  const audit = new AuditLog({ db: testDatabase(t, [auditMigrations]), clock });
  audit.record({ actor, action: 'old.event', outcome: 'success' });
  clock.advance(10 * 86_400_000);
  audit.record({ actor: { id: 'agent', kind: 'agent', onBehalfOf: 'u1' }, action: 'new.event', outcome: 'success' });
  assert.equal(await audit.prune({ olderThanDays: 5, actor: { id: 'system', kind: 'system' } }), 1);
  assert.deepEqual((await audit.query()).events.map((event) => event.action), ['audit.pruned', 'new.event']);
  assert.equal((await audit.query({ actorId: 'u1' })).events.length, 1, 'finds actions taken on someone’s behalf');
  await assert.rejects(audit.prune({ olderThanDays: 0, actor }), { code: 'RETENTION_INVALID' });
});
