// routes/repos.ts: the /repos endpoints, plus the two "find a repo to add"
// lists (/github/repos and /local-repos).
//
// Each route file exports a small Hono app ("sub-router") that app.ts mounts
// under a path. This keeps each feature's routes in one place as the API grows.

import { Hono } from "hono";
import type { Db } from "../db/index.js";
import { getRepoSummary, listRepos, type RepoRegistry } from "../db/repos.js";
import type { Store } from "../db/store.js";
import { bus } from "../events.js";
import type { AddRepoInput, RepoAdder } from "../repos/adder.js";
import { TaskError, type TaskManager } from "../tasks/manager.js";
import { readText } from "./tasks.js";

export function repoRoutes(db: Db, store: Store, manager: TaskManager, registry: RepoRegistry, adder: RepoAdder): Hono {
  const routes = new Hono();

  // GET /repos: the conversation list on the app's home screen, most recent
  // activity first (like Messages).
  routes.get("/", (c) => c.json(listRepos(db)));

  // POST /repos: add a repo from the app. Body is one of
  //   { "github": "owner/name" } | { "url": "https://…" } | { "path": "/Users/…" }
  // plus an optional "cloneId" that tags live repo.clone.progress events.
  // Waits until the clone finishes (can take a while for big repos).
  routes.post("/", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const input = parseAddInput(body);
    const cloneId = typeof body?.cloneId === "string" ? body.cloneId.slice(0, 64) : undefined;
    const result = await adder.add(input, cloneId);
    return c.json({ ...result, repo: getRepoSummary(db, result.repoId) }, result.existing ? 200 : 201);
  });

  // DELETE /repos/:id: swipe to delete. Hides the conversation; tasks, chat
  // history and every file on disk stay. Refused while an agent is working there.
  routes.delete("/:id", (c) => {
    const id = c.req.param("id");
    manager.repo(id); // 404 if unknown
    const busy = store.listTasks({ repoId: id, statuses: ["running", "queued", "waiting_on_user"] });
    if (busy.length > 0) throw new TaskError(409, "An agent is working in this repo. Stop its tasks first.");
    registry.remove(id);
    bus.publish({ type: "repos.changed", data: { at: Date.now() } });
    return c.json({ removed: id });
  });

  // GET /repos/:id/messages?before=<createdAt>&limit=50: a page of chat
  // history, plus the tasks those messages belong to (for the task cards).
  routes.get("/:id/messages", (c) => {
    const repoId = c.req.param("id");
    manager.repo(repoId); // 404 if unknown
    const before = Number(c.req.query("before")) || undefined;
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 200);
    const messages = store.listRepoMessages(repoId, { before, limit });
    const taskIds = [...new Set(messages.map((m) => m.taskId).filter((id): id is string => id !== null))];
    return c.json({ messages, tasks: store.getTasks(taskIds) });
  });

  // POST /repos/:id/messages { text }: "@Claude fix X" → new task.
  routes.post("/:id/messages", async (c) => {
    const text = await readText(c);
    return c.json(await manager.handleRepoMessage(c.req.param("id"), text), 201);
  });

  return routes;
}

/** The "find a repo" lists for the New Conversation sheet. */
export function repoSearchRoutes(adder: RepoAdder): Hono {
  const routes = new Hono();
  // GET /github/repos?q=drone
  routes.get("/github/repos", async (c) => c.json(await adder.listGitHub(c.req.query("q") ?? "")));
  // GET /local-repos?q=drone
  routes.get("/local-repos", async (c) => c.json(await adder.scanLocal(c.req.query("q") ?? "")));
  return routes;
}

/** Exactly one of github / url / path, as a non-empty string. */
function parseAddInput(body: Record<string, unknown> | null): AddRepoInput {
  const pick = (key: string) => (typeof body?.[key] === "string" && (body[key] as string).trim() ? (body[key] as string).trim() : null);
  const github = pick("github");
  const url = pick("url");
  const repoPath = pick("path");
  const given = [github, url, repoPath].filter(Boolean).length;
  if (given !== 1) throw new TaskError(400, 'Send exactly one of {"github": "owner/name"}, {"url": "…"} or {"path": "/…"}.');
  if (github) return { github };
  if (url) return { url };
  return { path: repoPath! };
}
