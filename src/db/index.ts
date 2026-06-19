// SQLite connection (node:sqlite, built into Node 22.5+).
// Run the app/seed with the --experimental-sqlite flag.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/environment';

const __dirname = dirname(fileURLToPath(import.meta.url));

const resolvedPath = resolve(process.cwd(), env.DB_PATH);

// Ensure the data directory exists before opening the file.
mkdirSync(dirname(resolvedPath), { recursive: true });

export const db = new DatabaseSync(resolvedPath);
db.exec('PRAGMA foreign_keys = ON;');
// WAL gives better concurrency but needs shared-memory support from the filesystem.
// Fall back silently to the default rollback journal where WAL is unavailable
// (e.g. some network/virtual mounts).
try {
  db.exec('PRAGMA journal_mode = WAL;');
} catch {
  /* keep default journal mode */
}

/** Apply schema.sql (idempotent — every statement uses IF NOT EXISTS). */
export function migrate(): void {
  const sql = readFileSync(resolve(__dirname, 'schema.sql'), 'utf8');
  db.exec(sql);
}
