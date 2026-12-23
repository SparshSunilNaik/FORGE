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
