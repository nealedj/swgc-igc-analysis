// Snapshot the database into `<data>/backups/swgc-YYYY-MM-DD.db`, keeping the newest `KEEP`.
// SQLite's online backup gives a consistent copy while the API holds the database open.
// Usage: node packages/db/scripts/backup.ts   (DATA_DIR as for the API and sync; KEEP default 7)
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { dataPaths, resolveDataDir } from '../src/paths.ts';

const keep = Number(process.env.KEEP ?? 7);
if (!Number.isInteger(keep) || keep < 1) {
  console.error('KEEP must be a whole number of backups, at least 1.');
  process.exit(2);
}

const { dataDir, dbPath } = dataPaths(resolveDataDir(process.env.DATA_DIR));
const dir = path.join(dataDir, 'backups');
mkdirSync(dir, { recursive: true });
const target = path.join(dir, `swgc-${new Date().toISOString().slice(0, 10)}.db`);

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
try {
  await db.backup(target);
} finally {
  db.close();
}
console.log(`backed up ${dbPath} to ${target}`);

const old = readdirSync(dir)
  .filter((f) => /^swgc-\d{4}-\d{2}-\d{2}\.db$/.test(f))
  .sort()
  .slice(0, -keep);
for (const f of old) {
  rmSync(path.join(dir, f));
  console.log(`removed old backup ${f}`);
}
