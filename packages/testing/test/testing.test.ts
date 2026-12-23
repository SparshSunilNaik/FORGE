import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ManualClock, onCleanup, sequentialIds, tempDir, testDatabase, waitFor } from '@forge-foundation/testing';

/** Stands in for a test context, so that its cleanup can be run and observed. */
function fakeContext() {
  const hooks: Array<() => void | Promise<void>> = [];
  return { after: (fn: () => void | Promise<void>) => void hooks.push(fn), finish: async () => { for (const hook of hooks) await hook(); } };
}

test('cleanup runs in reverse, and one failure does not skip the rest', async () => {
  const context = fakeContext();
  const order: number[] = [];
  onCleanup(context, () => void order.push(1));
  onCleanup(context, () => {
    order.push(2);
    throw new Error('second failed');
  });
  onCleanup(context, async () => void order.push(3));
  await assert.rejects(context.finish(), /second failed/);
  assert.deepEqual(order, [3, 2, 1]);
});

test('a database in a temporary folder is closed before the folder goes', async () => {
  const context = fakeContext();
  const dir = tempDir(context);
  const db = testDatabase(context, [], join(dir, 'a.db'));
  writeFileSync(join(dir, 'other'), '');
  await context.finish();
  assert.equal(existsSync(dir), false);
  assert.throws(() => db.get('SELECT 1'));
});

test('clock, ids and waiting', async () => {
  const clock = new ManualClock(1000);
  clock.advance(5);
  assert.equal(clock.now(), 1005);
  const ids = sequentialIds();
  assert.deepEqual([ids('a'), ids('a'), ids('b')], ['a_1', 'a_2', 'b_1']);
  let calls = 0;
  assert.equal(await waitFor(() => ++calls === 3 && 'ready'), 'ready');
  await assert.rejects(waitFor(() => false, { timeoutMs: 30, what: 'the impossible' }), /the impossible/);
});
