import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema.ts';

export * from './schema.ts';
export * from './meta.ts';
export * from './paths.ts';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../drizzle', import.meta.url));

function create(sqlite: Database.Database) {
  return drizzle({ client: sqlite, schema });
}

export type Db = ReturnType<typeof create>;

export interface OpenDbOptions {
  /** Apply pending migrations (default true). */
  migrate?: boolean;
}

/**
 * Open (creating if needed) the SQLite database in WAL mode with foreign keys enforced.
 * Must be on local block storage — WAL locking misbehaves on network mounts.
 */
export function openDb(file: string, opts: OpenDbOptions = {}): Db {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
  const db = create(sqlite);
  if (opts.migrate ?? true) migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return db;
}
