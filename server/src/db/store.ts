// db/store.ts: typed read/write helpers for tasks, messages and sessions.
//
// The database uses snake_case columns and JSON stored as TEXT. The rest of
// the server (and the iOS app, via the API) uses camelCase objects with real
// arrays. Every conversion between the two happens in this file, so nothing
// else has to think about row shapes.

import { randomBytes } from "node:crypto";
import type { AgentName } from "../config.js";
import type { Db } from "./index.js";

// ---------- Types (these are also the JSON the API returns) ----------

/**
 * The task lifecycle (PRD 4.10), plus two states the PRD doesn't name:
 *  - "done": the agent finished but changed no files (e.g. "explain X"), so
 *    there is nothing to review or merge.
 *  - "stopped": I tapped Stop, or the server restarted mid-run. Sending a
 *    follow-up resumes it.
 */
export type TaskStatus =
  | "queued"
  | "running"
  | "waiting_on_user"
  | "in_review"
  | "conflicted"
  | "merged"
  | "rejected"
  | "error"
  | "done"
  | "stopped";

/** Statuses where a worktree still exists and the task may get more work. */
export const OPEN_STATUSES: TaskStatus[] = ["queued", "running", "waiting_on_user", "in_review", "conflicted", "error", "done", "stopped"];

export interface DiffStats {
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface Task {
  id: string;
  repoId: string;
  title: string;
  status: TaskStatus;
  branch: string | null;
  baseSha: string | null;
  worktreePath: string | null;
  activeAgent: AgentName | null;
  queuePosition: number | null;
  changedFiles: string[];
  conflictFiles: string[];
  prNumber: number | null;
  prUrl: string | null;
  summary: string | null;
  testsStatus: "passed" | "failed" | "not_run" | null;
  stats: DiffStats | null;
  error: string | null;
  startedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type MessageAuthor = "me" | AgentName | "system";
export type MessageKind = "text" | "progress" | "question" | "result" | "pr_link" | "error" | "system";

export interface Message {
  id: string;
  repoId: string;
  taskId: string | null;
  author: MessageAuthor;
  kind: MessageKind;
  text: string;
  // Free-form extras the app uses for rendering, e.g. { options: [...] } on a
  // question, or { prNumber, filesChanged, ... } on a result. `unknown`
  // values (not `any`) so readers have to check before using them.
  meta: Record<string, unknown> | null;
  createdAt: number;
}

// ---------- ids + time ----------

/** Short random ids like "t_8f3k2a" (tasks) or "m_..." (messages). */
export function newId(prefix: "t" | "m"): string {
  return `${prefix}_${randomBytes(prefix === "t" ? 3 : 6).toString("hex")}`;
}

/**
 * A strictly increasing "now" in milliseconds. Two messages created in the
 * same millisecond would otherwise tie, and chat order (and pagination with
 * ?before=) depends on created_at being unique and ordered.
 */
let lastNow = 0;
export function now(): number {
  lastNow = Math.max(Date.now(), lastNow + 1);
  return lastNow;
}

// ---------- Row mapping ----------

interface TaskRow {
  id: string;
  repo_id: string;
  title: string;
  status: string;
  branch: string | null;
  base_sha: string | null;
  worktree_path: string | null;
  active_agent: string | null;
  queue_position: number | null;
  changed_files: string | null;
  conflict_files: string | null;
  pr_number: number | null;
  pr_url: string | null;
  summary: string | null;
  tests_status: string | null;
  stats: string | null;
  error: string | null;
  started_at: number | null;
  created_at: number;
  updated_at: number;
}

interface MessageRow {
  id: string;
  repo_id: string;
  task_id: string | null;
  author: string;
  kind: string;
  text: string;
  meta: string | null;
  created_at: number;
}

// JSON.parse returns `any`; we immediately narrow it to the type we stored.
function parseJson<T>(text: string | null, fallback: T): T {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    repoId: row.repo_id,
    title: row.title,
    status: row.status as TaskStatus,
    branch: row.branch,
    baseSha: row.base_sha,
    worktreePath: row.worktree_path,
    activeAgent: row.active_agent as AgentName | null,
    queuePosition: row.queue_position,
    changedFiles: parseJson<string[]>(row.changed_files, []),
    conflictFiles: parseJson<string[]>(row.conflict_files, []),
    prNumber: row.pr_number,
    prUrl: row.pr_url,
    summary: row.summary,
    testsStatus: row.tests_status as Task["testsStatus"],
    stats: parseJson<DiffStats | null>(row.stats, null),
    error: row.error,
    startedAt: row.started_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    repoId: row.repo_id,
    taskId: row.task_id,
    author: row.author as MessageAuthor,
    kind: row.kind as MessageKind,
    text: row.text,
    meta: parseJson<Record<string, unknown> | null>(row.meta, null),
    createdAt: row.created_at,
  };
}

// camelCase Task field → snake_case column, for partial updates.
const TASK_COLUMNS: Record<string, string> = {
  title: "title",
  status: "status",
  branch: "branch",
  baseSha: "base_sha",
  worktreePath: "worktree_path",
  activeAgent: "active_agent",
  queuePosition: "queue_position",
  changedFiles: "changed_files",
  conflictFiles: "conflict_files",
  prNumber: "pr_number",
  prUrl: "pr_url",
  summary: "summary",
  testsStatus: "tests_status",
  stats: "stats",
  error: "error",
  startedAt: "started_at",
};
const JSON_FIELDS = new Set(["changedFiles", "conflictFiles", "stats"]);

// ---------- The store ----------

/**
 * A thin class over the database. Kept as one object so the task manager,
 * routes and PR watcher all share the same prepared statements.
 */
export class Store {
  constructor(readonly db: Db) {}

  // --- tasks ---

  createTask(input: { repoId: string; title: string; agent: AgentName }): Task {
    const id = newId("t");
    const t = now();
    this.db
      .prepare(
        `INSERT INTO tasks (id, repo_id, title, status, active_agent, created_at, updated_at)
         VALUES (?, ?, ?, 'queued', ?, ?, ?)`,
      )
      .run(id, input.repoId, input.title, input.agent, t, t);
    return this.getTask(id)!;
  }

  getTask(id: string): Task | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined;
    return row ? toTask(row) : null;
  }

  /** Updates only the given fields and bumps updated_at. Returns the fresh task. */
  updateTask(id: string, changes: Partial<Omit<Task, "id" | "repoId" | "createdAt" | "updatedAt">>): Task {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(changes)) {
      const column = TASK_COLUMNS[key];
      if (!column || value === undefined) continue;
      sets.push(`${column} = ?`);
      values.push(JSON_FIELDS.has(key) && value !== null ? JSON.stringify(value) : value);
    }
    sets.push("updated_at = ?");
    values.push(now(), id);
    this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    return this.getTask(id)!;
  }

  listTasks(filter: { repoId?: string; statuses?: TaskStatus[] } = {}): Task[] {
    const where: string[] = [];
    const values: unknown[] = [];
    if (filter.repoId) {
      where.push("repo_id = ?");
      values.push(filter.repoId);
    }
    if (filter.statuses?.length) {
      where.push(`status IN (${filter.statuses.map(() => "?").join(", ")})`);
      values.push(...filter.statuses);
    }
    const sql = `SELECT * FROM tasks ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY updated_at DESC`;
    return (this.db.prepare(sql).all(...values) as TaskRow[]).map(toTask);
  }

  getTasks(ids: string[]): Task[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM tasks WHERE id IN (${ids.map(() => "?").join(", ")})`)
      .all(...ids) as TaskRow[];
    return rows.map(toTask);
  }

  // --- messages ---

  addMessage(input: Omit<Message, "id" | "createdAt" | "meta"> & { meta?: Record<string, unknown> | null }): Message {
    const message: Message = { ...input, meta: input.meta ?? null, id: newId("m"), createdAt: now() };
    this.db
      .prepare(
        `INSERT INTO messages (id, repo_id, task_id, author, kind, text, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.repoId,
        message.taskId,
        message.author,
        message.kind,
        message.text,
        message.meta ? JSON.stringify(message.meta) : null,
        message.createdAt,
      );
    return message;
  }

  /**
   * A page of a repo's chat, oldest → newest. `before` is a createdAt cursor:
   * the app passes the oldest timestamp it has to load the page above it.
   * Progress messages are left out: they're the "Activity" log in task detail.
   */
  listRepoMessages(repoId: string, opts: { before?: number; limit: number }): Message[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE repo_id = ? AND kind != 'progress' AND created_at < ?
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(repoId, opts.before ?? Number.MAX_SAFE_INTEGER, opts.limit) as MessageRow[];
    // We fetched newest-first (so LIMIT keeps the newest), then flip for display.
    return rows.reverse().map(toMessage);
  }

  /** Every message in a task, progress included, oldest → newest. */
  listTaskMessages(taskId: string): Message[] {
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE task_id = ? ORDER BY created_at ASC")
      .all(taskId) as MessageRow[];
    return rows.map(toMessage);
  }

  // --- sessions ---

  saveSession(taskId: string, agent: AgentName, agentSessionId: string): void {
    // Skip duplicates: a resumed run usually reports the same session id.
    const existing = this.getSessionId(taskId, agent);
    if (existing === agentSessionId) return;
    this.db
      .prepare("INSERT INTO sessions (task_id, agent, agent_session_id, created_at) VALUES (?, ?, ?, ?)")
      .run(taskId, agent, agentSessionId, now());
  }

  /** The latest session this agent had in this task, for resuming. */
  getSessionId(taskId: string, agent: AgentName): string | null {
    const row = this.db
      .prepare("SELECT agent_session_id FROM sessions WHERE task_id = ? AND agent = ? ORDER BY id DESC LIMIT 1")
      .get(taskId, agent) as { agent_session_id: string } | undefined;
    return row?.agent_session_id ?? null;
  }
}
