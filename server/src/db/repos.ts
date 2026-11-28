// db/repos.ts: reading and writing the `repos` table.
//
// repos.json is the source of truth for *which* repos exist (PRD open
// question: repos are config-only in v1). We copy it into the database on
// every startup so the other tables (tasks, messages) can reference repos
// with real foreign keys, and so queries can join against them.

import type { RepoConfig } from "../config.js";
import type { Db } from "./index.js";

/** The status dot on the conversation list (PRD 4.1). */
export type RepoStatus = "idle" | "running" | "waiting_on_user" | "conflicted" | "in_review" | "error";

/** What GET /repos returns for each repo. This is the API shape the iOS app decodes. */
export interface RepoSummary {
  id: string;
  displayName: string;
  defaultBranch: string;
  defaultAgent: string;
  status: RepoStatus;
  // The latest chat bubble, for the preview line under the repo name.
  lastMessage: { author: string; text: string; createdAt: number } | null;
  // The task that decides the status dot, so the list can say
  // "Running · 6m" or open it directly. Null when idle.
  statusTask: { id: string; title: string; status: string; activeAgent: string | null; startedAt: number | null } | null;
}

// Which task "wins" the repo's status dot when several are active. Things
// that need me come first, then work in progress, then things to review.
const STATUS_PRIORITY: RepoStatus[] = ["waiting_on_user", "conflicted", "error", "running", "in_review"];

/**
 * Inserts new repos and updates changed ones. Repos removed from repos.json
 * are *not* deleted, because their old tasks and messages still point at
 * them. They just stop being listed (see listRepos).
 */
export function syncRepos(db: Db, repos: RepoConfig[]): void {
  // "INSERT ... ON CONFLICT DO UPDATE" is SQLite's upsert: insert the row, or
  // if the id already exists, update it in place.
  const upsert = db.prepare(`
    INSERT INTO repos (id, display_name, path, remote, default_branch, default_agent, test_command)
    VALUES (@id, @displayName, @path, @remote, @defaultBranch, @defaultAgent, @testCommand)
    ON CONFLICT (id) DO UPDATE SET
      display_name   = excluded.display_name,
      path           = excluded.path,
      remote         = excluded.remote,
      default_branch = excluded.default_branch,
      default_agent  = excluded.default_agent,
      test_command   = excluded.test_command
  `);

  // One transaction for the whole sync: faster, and all-or-nothing.
  db.transaction(() => {
    for (const repo of repos) {
      // SQLite can't bind `undefined`, so turn a missing testCommand into NULL.
      upsert.run({ ...repo, testCommand: repo.testCommand ?? null });
    }
  })();
}

// The raw row shape from the SQL query below (snake_case, like the columns).
interface RepoRow {
  id: string;
  display_name: string;
  default_branch: string;
  default_agent: string;
  last_author: string | null;
  last_text: string | null;
  last_created_at: number | null;
}

/**
 * Lists the repos currently in repos.json (in config order) with their latest
 * message. `activeIds` is the list from config, so repos removed from the
 * file disappear from the app without deleting their history.
 */
export function listRepos(db: Db, activeIds: string[]): RepoSummary[] {
  // For each repo, a subquery picks its single newest message. In M0 there
  // are no messages yet, so the last_* columns are all NULL.
  const getRepo = db.prepare(`
    SELECT r.id, r.display_name, r.default_branch, r.default_agent,
           m.author AS last_author, m.text AS last_text, m.created_at AS last_created_at
    FROM repos r
    LEFT JOIN messages m ON m.id = (
      SELECT id FROM messages WHERE repo_id = r.id AND kind != 'progress' ORDER BY created_at DESC LIMIT 1
    )
    WHERE r.id = ?
  `);

  const summaries: RepoSummary[] = [];
  for (const id of activeIds) {
    const row = getRepo.get(id) as RepoRow | undefined;
    if (row) summaries.push(toSummary(row, pickStatusTask(db, id)));
  }
  return summaries;
}

interface StatusTaskRow {
  id: string;
  title: string;
  status: string;
  active_agent: string | null;
  started_at: number | null;
}

/** The highest-priority active task in a repo, or null if nothing is going on. */
function pickStatusTask(db: Db, repoId: string): StatusTaskRow | null {
  const rows = db
    .prepare(
      `SELECT id, title, status, active_agent, started_at FROM tasks
       WHERE repo_id = ? AND status IN ('waiting_on_user','conflicted','error','running','queued','in_review')
       ORDER BY updated_at DESC`,
    )
    .all(repoId) as StatusTaskRow[];
  // A queued task counts as "running" for the dot: work is on its way.
  const rank = (s: string) => STATUS_PRIORITY.indexOf((s === "queued" ? "running" : s) as RepoStatus);
  return rows.sort((a, b) => rank(a.status) - rank(b.status))[0] ?? null;
}

function toSummary(row: RepoRow, task: StatusTaskRow | null): RepoSummary {
  return {
    id: row.id,
    displayName: row.display_name,
    defaultBranch: row.default_branch,
    defaultAgent: row.default_agent,
    status: task ? ((task.status === "queued" ? "running" : task.status) as RepoStatus) : "idle",
    statusTask: task
      ? { id: task.id, title: task.title, status: task.status, activeAgent: task.active_agent, startedAt: task.started_at }
      : null,
    lastMessage:
      row.last_text !== null && row.last_author !== null && row.last_created_at !== null
        ? { author: row.last_author, text: row.last_text, createdAt: row.last_created_at }
        : null,
  };
}
