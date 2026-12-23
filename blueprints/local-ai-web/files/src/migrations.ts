import type { MigrationSet } from '@forge-foundation/storage';

/** Never edit a migration that has run anywhere: add another. */
export const migrations: MigrationSet[] = [
  {
    namespace: 'app',
    migrations: [
      {
        version: 1,
        name: 'conversations and messages',
        up: `
          CREATE TABLE conversations (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
          ) STRICT;
          CREATE TABLE messages (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE,
            conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
            content TEXT NOT NULL,
            reasoning TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL CHECK (status IN ('complete', 'streaming', 'stopped', 'failed', 'interrupted')),
            error TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER, duration_ms INTEGER,
            created_at INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX messages_conversation ON messages (conversation_id, seq);`,
      },
    ],
  },
];
