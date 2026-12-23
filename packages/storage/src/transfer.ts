import { ForgeError } from '@forge-foundation/core';
import type { SqliteDatabase, SqlValue } from './database.ts';
import { schemaVersions } from './migrations.ts';

type Encoded = null | number | string | { $bigint: string } | { $bytes: string };

/** A portable JSON export. It holds rows and versions, not table definitions. */
export interface DataExport {
  format: 'forge-data-export';
  formatVersion: 1;
  exportedAt: string;
  schema: Record<string, number>;
  tables: Record<string, { columns: string[]; rows: Encoded[][] }>;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

function userTables(db: SqliteDatabase): string[] {
  return db
    .all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name <> '_forge_migrations' ORDER BY name")
    .map((row) => row.name);
}

const columnsOf = (db: SqliteDatabase, table: string) =>
  db.all<{ name: string; hidden: number }>(`PRAGMA table_xinfo(${quote(table)})`).filter((c) => c.hidden === 0).map((c) => c.name);

const encode = (value: SqlValue): Encoded =>
  typeof value === 'bigint' ? { $bigint: value.toString() } : value instanceof Uint8Array ? { $bytes: Buffer.from(value).toString('base64') } : value;

function decode(value: Encoded): SqlValue {
  if (value === null || typeof value !== 'object') return value;
  return '$bigint' in value ? BigInt(value.$bigint) : Buffer.from(value.$bytes, 'base64');
}

export function exportData(db: SqliteDatabase, options: { tables?: string[] } = {}): DataExport {
  return db.transaction(() => {
    const known = userTables(db);
    const chosen = options.tables ?? known;
    const tables: DataExport['tables'] = {};
    for (const table of chosen) {
      if (!known.includes(table)) throw new ForgeError('EXPORT_UNKNOWN_TABLE', `There is no table "${table}".`, { category: 'not_found' });
      const columns = columnsOf(db, table);
      const rows = db.all(`SELECT ${columns.map(quote).join(', ')} FROM ${quote(table)}`);
      tables[table] = { columns, rows: rows.map((row) => columns.map((column) => encode(row[column] as SqlValue))) };
    }
    return { format: 'forge-data-export', formatVersion: 1, exportedAt: new Date().toISOString(), schema: schemaVersions(db), tables };
  }, 'deferred');
}

/** Load an export into a migrated database whose target tables are empty. All rows or none. */
export function importData(db: SqliteDatabase, data: DataExport): Record<string, number> {
  if (data?.format !== 'forge-data-export' || data.formatVersion !== 1) {
    throw new ForgeError('IMPORT_INVALID', 'This is not a FORGE data export this version can read.', { category: 'validation' });
  }
  const current = schemaVersions(db);
  for (const [namespace, version] of Object.entries(data.schema)) {
    if (current[namespace] !== version) {
      throw new ForgeError('IMPORT_INCOMPATIBLE', `The export has "${namespace}" at version ${version}; this database has ${current[namespace] ?? 'none'}.`, {
        category: 'conflict',
        hint: 'Migrate the source before exporting, or import with the matching application version.',
      });
    }
  }
  return db.transaction(() => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    const known = userTables(db);
    const counts: Record<string, number> = {};
    for (const [table, { columns, rows }] of Object.entries(data.tables)) {
      if (!known.includes(table)) throw new ForgeError('IMPORT_INVALID', `This database has no table "${table}".`, { category: 'validation' });
      const actual = columnsOf(db, table);
      if (!columns.every((column) => actual.includes(column))) throw new ForgeError('IMPORT_INVALID', `Columns of "${table}" do not match.`, { category: 'validation' });
      if (db.get(`SELECT 1 AS found FROM ${quote(table)} LIMIT 1`)) {
        throw new ForgeError('IMPORT_NOT_EMPTY', `Table "${table}" already has rows.`, { category: 'conflict', hint: 'Import into a new database.' });
      }
      const sql = `INSERT INTO ${quote(table)} (${columns.map(quote).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
      for (const row of rows) db.run(sql, row.map(decode));
      counts[table] = rows.length;
    }
    return counts;
  });
}
