// db/index.ts: opens the SQLite database and brings its schema up to date.
//
// We use better-sqlite3, which is *synchronous*: queries return values
// directly instead of Promises. That sounds wrong for a server, but SQLite is
// an in-process library reading a local file, so queries take microseconds.
// Making them async would add overhead and complexity for no gain.

import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { runMigrations } from "./migrations.js";

// A type alias so other files can say `Db` without importing better-sqlite3.
export type Db = Database.Database;

/**
 * Opens (or creates) the database at `dbPath`. Pass ":memory:" for a
 * throwaway in-memory database, which the tests use.
 */
export function openDatabase(dbPath: string): Db {
  if (dbPath !== ":memory:") {
    // SQLite creates the file but not missing parent folders (e.g. data/).
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);

  // WAL (write-ahead log) mode lets reads happen while a write is in
  // progress. Later milestones write progress messages while the app reads
  // chat history, so this avoids "database is locked" errors.
  db.pragma("journal_mode = WAL");
  // SQLite ignores REFERENCES constraints unless this is switched on
  // (for backwards compatibility). We want them enforced.
  db.pragma("foreign_keys = ON");

  runMigrations(db);
  return db;
}
