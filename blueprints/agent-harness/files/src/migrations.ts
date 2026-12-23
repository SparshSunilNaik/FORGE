import type { MigrationSet } from '@forge-foundation/storage';

/** Never edit a migration that has run anywhere: add another. */
export const migrations: MigrationSet[] = [
  {
    namespace: 'app',
    migrations: [
      {
        version: 1,
        name: 'runs, messages and tool calls',
        up: `
          CREATE TABLE runs (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE, owner_id TEXT NOT NULL, owner_token TEXT, goal TEXT NOT NULL, model TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled')),
            steps INTEGER NOT NULL DEFAULT 0, answer TEXT, error_code TEXT, error_message TEXT,
            job_id TEXT, correlation_id TEXT NOT NULL, idempotency_key TEXT,
            created_at INTEGER NOT NULL, finished_at INTEGER
          ) STRICT;
          CREATE UNIQUE INDEX runs_key ON runs (owner_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
          CREATE INDEX runs_status ON runs (status);
          CREATE TABLE run_messages (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE, message TEXT NOT NULL, created_at INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX run_messages_run ON run_messages (run_id, seq);
          CREATE TABLE run_calls (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE, run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
            model_call_id TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('new', 'started', 'waiting', 'done')),
            approval_id TEXT, outcome TEXT, created_at INTEGER NOT NULL, finished_at INTEGER
          ) STRICT;
          CREATE INDEX run_calls_run ON run_calls (run_id, seq);
          CREATE INDEX run_calls_approval ON run_calls (approval_id) WHERE approval_id IS NOT NULL;`,
      },
    ],
  },
];
