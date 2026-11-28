// migrations.ts: the database schema, as an ordered list of steps.
//
// Why migrations instead of one big CREATE TABLE script? The database file
// lives on disk and survives restarts (PRD acceptance: "restarting the server
// doesn't lose tasks or chat history"). When a later milestone needs a new
// column, we can't just drop and recreate tables. Instead we append a new
// migration, and each database runs only the steps it hasn't seen yet.
//
// How we track "seen": SQLite has a built-in integer slot per database file,
// `PRAGMA user_version`, which starts at 0. After running migration N we set
// user_version = N. No extra bookkeeping table needed.
//
// RULE: never edit a migration that has already shipped. Add a new one.

import type Database from "better-sqlite3";

// Index 0 is migration 1, index 1 is migration 2, and so on.
const MIGRATIONS: string[] = [
  // --- 1: initial schema (PRD section 8) ---
  `
  -- One row per repo = one conversation in the app.
  -- Synced from repos.json on every startup (see db/repos.ts).
  CREATE TABLE repos (
    id             TEXT PRIMARY KEY,   -- "hope-drone"
    display_name   TEXT NOT NULL,      -- "Hope Drone"
    path           TEXT NOT NULL,      -- main checkout on this machine
    remote         TEXT NOT NULL,
    default_branch TEXT NOT NULL DEFAULT 'main',
    default_agent  TEXT NOT NULL DEFAULT 'claude',
    test_command   TEXT                -- not in the PRD table; comes from repos.json
  );

  -- One row per unit of work. Each task gets its own git worktree + branch.
  CREATE TABLE tasks (
    id             TEXT PRIMARY KEY,   -- "t_8f3k"
    repo_id        TEXT NOT NULL REFERENCES repos(id),
    title          TEXT NOT NULL,
    -- queued | running | waiting_on_user | in_review | conflicted | merged | rejected | error
    status         TEXT NOT NULL,
    branch         TEXT,               -- agent/<agent>/<task-id>
    base_sha       TEXT,               -- main commit the branch was last based on
    worktree_path  TEXT,
    active_agent   TEXT,
    queue_position INTEGER,            -- null unless queued
    changed_files  TEXT,               -- JSON array, for the overlap checker
    conflict_files TEXT,               -- JSON array, set when status = conflicted
    pr_number      INTEGER,
    pr_url         TEXT,
    created_at     INTEGER NOT NULL,   -- unix milliseconds
    updated_at     INTEGER NOT NULL
  );

  -- Every chat bubble: mine, an agent's, or a system notice.
  CREATE TABLE messages (
    id         TEXT PRIMARY KEY,
    repo_id    TEXT NOT NULL REFERENCES repos(id),
    task_id    TEXT REFERENCES tasks(id),  -- null for messages not tied to a task
    author     TEXT NOT NULL,              -- me | claude | cursor | codex | system
    kind       TEXT NOT NULL,              -- text | progress | question | result | pr_link | error
    text       TEXT NOT NULL,
    meta       TEXT,                       -- JSON, e.g. { filesChanged, additions, deletions }
    created_at INTEGER NOT NULL
  );

  -- The agent's own session id, so follow-ups resume with full context.
  CREATE TABLE sessions (
    id               INTEGER PRIMARY KEY,  -- auto-increments in SQLite
    task_id          TEXT NOT NULL REFERENCES tasks(id),
    agent            TEXT NOT NULL,
    agent_session_id TEXT NOT NULL,
    created_at       INTEGER NOT NULL
  );

  -- Indexes for the queries we know we'll run: a repo's chat history (newest
  -- first, paginated), a task's messages, and a repo's tasks.
  CREATE INDEX messages_by_repo ON messages (repo_id, created_at);
  CREATE INDEX messages_by_task ON messages (task_id, created_at);
  CREATE INDEX tasks_by_repo    ON tasks (repo_id, updated_at);
  CREATE INDEX sessions_by_task ON sessions (task_id);
  `,

  // --- 2: task fields the run loop needs beyond the PRD table ---
  `
  ALTER TABLE tasks ADD COLUMN summary      TEXT;     -- agent's latest result summary
  ALTER TABLE tasks ADD COLUMN tests_status TEXT;     -- passed | failed | not_run
  ALTER TABLE tasks ADD COLUMN stats        TEXT;     -- JSON { filesChanged, additions, deletions }
  ALTER TABLE tasks ADD COLUMN error        TEXT;     -- last error message, when status = error
  ALTER TABLE tasks ADD COLUMN started_at   INTEGER;  -- when the current run started ("Running · 6m")
  `,

  // --- 3: repos added from the app (not just repos.json) ---
  `
  ALTER TABLE repos ADD COLUMN source     TEXT NOT NULL DEFAULT 'config'; -- config | github | url | local
  ALTER TABLE repos ADD COLUMN sort_order INTEGER;  -- position in repos.json; null for app-added repos
  ALTER TABLE repos ADD COLUMN removed_at INTEGER;  -- swipe-to-delete hides the repo; history stays
  ALTER TABLE repos ADD COLUMN created_at INTEGER;
  `,
];

/** Runs every migration this database hasn't run yet. Safe to call on every startup. */
export function runMigrations(db: Database.Database): void {
  // `pluck` returns just the first column's value instead of a row object,
  // so we get 0 instead of { user_version: 0 }.
  const current = db.pragma("user_version", { simple: true }) as number;

  for (let version = current + 1; version <= MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version - 1]!;
    // db.transaction(fn) wraps fn in BEGIN/COMMIT. If any statement fails, the
    // whole migration rolls back, so we never end up half-migrated.
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${version}`);
    })();
    console.log(`[db] applied migration ${version}`);
  }
}
