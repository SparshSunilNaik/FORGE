# Data and jobs

## Storage

Data is in one SQLite database, `data/app.db`. FORGE uses the SQLite that comes with Node.js, so there
is nothing to install. PostgreSQL and other databases are not supported.

<!-- example: storage.ts -->
```ts
import { migrate, openDatabase, type MigrationSet } from '@forge-foundation/storage';

const notes: MigrationSet = {
  namespace: 'notes',
  migrations: [
    { version: 1, name: 'notes', up: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT' },
    { version: 2, name: 'pinned', up: 'ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0' },
  ],
};

const db = openDatabase({ path: ':memory:' });
console.log(migrate(db, [notes]).length, 'migrations ran');

try {
  db.transaction(() => {
    db.run('INSERT INTO notes (body) VALUES (?)', ['kept only if everything succeeds']);
    throw new Error('something failed');
  });
} catch {}
db.run('INSERT INTO notes (body, pinned) VALUES (?, ?)', ['remember the milk', 1]);
for (const { body } of db.all<{ body: string }>('SELECT body FROM notes WHERE pinned = ?', [1])) console.log(body);
db.close();

// Output:
// 2 migrations ran
// remember the milk
```
<!-- /example -->

Your tables go into `src/migrations.ts`. Migrations run when the application starts, each in a
transaction, after a copy of the database was saved. Never edit a migration that has run anywhere:
FORGE compares checksums and refuses to start. Add another one. A database that is newer than the
application is refused too.

One process at a time may own the data folder. A second one stops with a clear message.

## Jobs

<!-- example: jobs.ts -->
```ts
import { createApp } from '@forge-foundation/core';
import { Jobs, defineJob, jobMigrations, jobsCapability } from '@forge-foundation/jobs';
import { storageCapability } from '@forge-foundation/storage';
import { z } from 'zod';

const done = Promise.withResolvers<void>();
const app = createApp({
  name: 'example',
  version: '1.0.0',
  capabilities: [storageCapability({ path: ':memory:', migrations: [jobMigrations] }), jobsCapability({ concurrency: 2 })],
});
await app.start();

const { queue } = app.get(Jobs);
let tries = 0;
queue.register(
  defineJob({
    type: 'mail.send',
    payload: z.strictObject({ to: z.string() }),
    maxAttempts: 3,
    backoff: { baseMs: 10, maxMs: 100 },
    // This can run more than once for one job. Give `jobId` to the mail service, so that it sends once.
    handler: async ({ to }, { attempt }) => {
      tries++;
      if (attempt === 1) throw new Error('the mail service is busy');
      console.log(`sent to ${to} at attempt ${attempt}`);
      done.resolve();
      return { to };
    },
  }),
);

const first = await queue.enqueue('mail.send', { to: 'ann' }, { idempotencyKey: 'welcome:ann' });
const again = await queue.enqueue('mail.send', { to: 'ann' }, { idempotencyKey: 'welcome:ann' });
console.log('same job:', first.job.id === again.job.id);
await done.promise;
console.log(`${tries} tries`);
await app.stop();

// Output:
// same job: true
// sent to ann at attempt 2
// 2 tries
```
<!-- /example -->

**Delivery.** A job runs *at least once*. A worker holds it with a lease and renews it. After a crash
the lease ends and another worker runs the job again, from the beginning. There is no promise of
exactly once, so make the effects of a handler safe to repeat, with `jobId` as the key.

| State | Meaning |
| --- | --- |
| `queued` | Waits for its time or a free worker |
| `running` | Held by a worker |
| `succeeded`, `cancelled` | Finished |
| `dead` | All attempts failed. It stays, with its log, until you retry it |

Clean shutdown waits `jobs.drainSeconds` for running jobs and then returns them to the queue. Work can
be scheduled at a fixed interval with `queue.schedule`. There are no cron expressions.

The agent harness is stricter with tools: a call starts *at most once*. If the application stops during
one, the model is told that the outcome is unknown.

## Backups

```sh
forge backup --label "before the change"
forge backup --list
forge restore latest --to copy.db
forge restore latest --replace
```

A backup is taken while the application runs. It is opened and checked before it counts, and comes
with a checksum. `forge restore` never replaces a database unless you say `--replace`, confirm, and
have stopped the application. It keeps the replaced one next to it.

Backups are on the same disk and not encrypted. Copy important ones elsewhere.

## Audit log

The audit log records who did what, with which permission and outcome. Database triggers refuse
changes to it. Someone who can write to the database file can still remove them, so it is not proof
against the owner of the computer.

One correlation id links a request, its approvals, tool calls, jobs and outcome:
`GET /api/audit?correlationId=…` in the harness, or "Trace" in the workbench.

## Logs, metrics and health

Logs are JSON or text on standard error, set by `logging.format` and `logging.level`. Common kinds of
secrets are removed. `/healthz` says that the process lives, `/readyz` that every capability works.
The harness serves counters and timings at `/metrics` in the Prometheus text format, to callers with
`metrics:read`. All numbers are measured in the running process and start at zero with it.
