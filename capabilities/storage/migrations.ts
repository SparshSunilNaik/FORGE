import type { MigrationSet } from '@forge-foundation/storage';

/**
 * Your tables. Number migrations 1, 2, 3… and never edit one that has run anywhere:
 * add another. They run when the application starts.
 */
export const migrations: MigrationSet[] = [{ namespace: 'app', migrations: [] }];
