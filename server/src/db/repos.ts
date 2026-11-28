// db/repos.ts: reading and writing the `repos` table.
//
// Which repos exist (PRD open question, now answered): repos can be added from the app (GitHub, a URL,
// or a folder on this Mac) or seeded from repos.json. The database is the
// source of truth either way, so tasks/messages can reference repos with
// real foreign keys.

import type { AgentName, RepoConfig } from "../config.js";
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
 * Seeds repos from repos.json (optional) on startup: inserts new ones and
 * updates changed ones. It never un-removes a repo: if you swiped one away
 * in the app, it stays gone even though it's still in the file.
 */
export function syncRepos(db: Db, repos: RepoConfig[]): void {
  // "INSERT ... ON CONFLICT DO UPDATE" is SQLite's upsert: insert the row, or
  // if the id already exists, update it in place (removed_at untouched).
  const upsert = db.prepare(`
    INSERT INTO repos (id, display_name, path, remote, default_branch, default_agent, test_command, source, sort_order, created_at)
    VALUES (@id, @displayName, @path, @remote, @defaultBranch, @defaultAgent, @testCommand, 'config', @sortOrder, @now)
    ON CONFLICT (id) DO UPDATE SET
      display_name   = excluded.display_name,
      path           = excluded.path,
      remote         = excluded.remote,
      default_branch = excluded.default_branch,
      default_agent  = excluded.default_agent,
      test_command   = excluded.test_command,
      sort_order     = excluded.sort_order
  `);

  // One transaction for the whole sync: faster, and all-or-nothing.
  db.transaction(() => {
    repos.forEach((repo, index) => {
      // SQLite can't bind `undefined`, so turn a missing testCommand into NULL.
      upsert.run({ ...repo, testCommand: repo.testCommand ?? null, sortOrder: index, now: Date.now() });
    });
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
 * Every active (not removed) repo with its latest message, ordered like the
 * Messages app: most recent activity first. Repos with no messages yet keep
 * their repos.json order, then newest-added first.
 */
export function listRepos(db: Db): RepoSummary[] {
  const rows = db
    .prepare(
      `SELECT r.id, r.display_name, r.default_branch, r.default_agent,
              m.author AS last_author, m.text AS last_text, m.created_at AS last_created_at
       FROM repos r
       LEFT JOIN messages m ON m.id = (
         SELECT id FROM messages WHERE repo_id = r.id AND kind != 'progress' ORDER BY created_at DESC LIMIT 1
       )
       WHERE r.removed_at IS NULL
       ORDER BY (m.created_at IS NULL), m.created_at DESC, (r.sort_order IS NULL), r.sort_order, r.created_at DESC`,
    )
    .all() as RepoRow[];
  return rows.map((row) => toSummary(row, pickStatusTask(db, row.id)));
}

/** One repo's summary (for the POST /repos response). */
export function getRepoSummary(db: Db, id: string): RepoSummary | null {
  return listRepos(db).find((r) => r.id === id) ?? null;
}

// ---------- The registry: the set of repos agents can work on ----------

export type RepoSource = "config" | "github" | "url" | "local";

interface RepoConfigRow {
  id: string;
  display_name: string;
  path: string;
  remote: string;
  default_branch: string;
  default_agent: string;
  test_command: string | null;
  removed_at: number | null;
}

function toConfig(row: RepoConfigRow): RepoConfig {
  return {
    id: row.id,
    displayName: row.display_name,
    path: row.path,
    remote: row.remote,
    defaultBranch: row.default_branch,
    defaultAgent: row.default_agent as AgentName,
    testCommand: row.test_command ?? undefined,
  };
}

/**
 * The database is the source of truth for repos (repos.json is only an
 * optional seed). Everything that needs "the repo with id X" goes through
 * here, so repos added from the app work exactly like configured ones.
 */
export class RepoRegistry {
  constructor(private readonly db: Db) {}

  /** Active repos only. */
  list(): RepoConfig[] {
    const rows = this.db.prepare("SELECT * FROM repos WHERE removed_at IS NULL ORDER BY (sort_order IS NULL), sort_order, created_at").all() as RepoConfigRow[];
    return rows.map(toConfig);
  }

  /** An active repo by id, or null. */
  get(id: string): RepoConfig | null {
    const row = this.db.prepare("SELECT * FROM repos WHERE id = ? AND removed_at IS NULL").get(id) as RepoConfigRow | undefined;
    return row ? toConfig(row) : null;
  }

  /** Any repo (active or removed) checked out at this path. */
  findByPath(repoPath: string): { repo: RepoConfig; removed: boolean } | null {
    const row = this.db.prepare("SELECT * FROM repos WHERE path = ? ORDER BY (removed_at IS NULL) DESC LIMIT 1").get(repoPath) as RepoConfigRow | undefined;
    return row ? { repo: toConfig(row), removed: row.removed_at !== null } : null;
  }

  /** Inserts a new repo, picking a free id from `name` ("Hope Drone" → "hope-drone", "hope-drone-2", …). */
  add(input: Omit<RepoConfig, "id"> & { name: string; source: RepoSource }): RepoConfig {
    const id = this.freeId(slugify(input.name));
    this.db
      .prepare(
        `INSERT INTO repos (id, display_name, path, remote, default_branch, default_agent, test_command, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.displayName, input.path, input.remote, input.defaultBranch, input.defaultAgent, input.testCommand ?? null, input.source, Date.now());
    return this.get(id)!;
  }

  /** Brings back a removed repo (e.g. you re-add a repo you swiped away). */
  restore(id: string): RepoConfig {
    this.db.prepare("UPDATE repos SET removed_at = NULL WHERE id = ?").run(id);
    return this.get(id)!;
  }

  /** Hides the repo. Rows stay (tasks/messages point at it); files on disk are untouched. */
  remove(id: string): void {
    this.db.prepare("UPDATE repos SET removed_at = ? WHERE id = ?").run(Date.now(), id);
  }

  private freeId(base: string): string {
    const taken = new Set((this.db.prepare("SELECT id FROM repos").all() as Array<{ id: string }>).map((r) => r.id));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }
}

/** "Hope_Drone.v2" → "hope-drone-v2". Repo ids must match /^[a-z0-9][a-z0-9-]*$/. */
export function slugify(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "repo";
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
