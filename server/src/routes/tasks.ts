// routes/tasks.ts: everything under /tasks/:id (PRD API section).

import { existsSync } from "node:fs";
import { Hono, type Context } from "hono";
import type { Store } from "../db/store.js";
import { structuredDiff } from "../git.js";
import { TaskError, type TaskManager } from "../tasks/manager.js";

export function taskRoutes(store: Store, manager: TaskManager): Hono {
  const routes = new Hono();

  // GET /tasks/:id: the task, all its messages (progress included, for the
  // Activity log), and whether an agent is working on it right now.
  routes.get("/:id", (c) => {
    const task = store.getTask(c.req.param("id"));
    if (!task) return c.json({ error: "not_found" }, 404);
    return c.json({ task, messages: store.listTaskMessages(task.id) });
  });

  // GET /tasks/:id/diff: the structured diff (= the PR diff, main...branch).
  routes.get("/:id/diff", async (c) => {
    const task = store.getTask(c.req.param("id"));
    if (!task) return c.json({ error: "not_found" }, 404);
    // No worktree (merged/rejected tasks are cleaned up), or the folder was
    // deleted by hand: a clear 409 the app can show, not a 500.
    if (!task.worktreePath || !existsSync(task.worktreePath)) {
      return c.json({ error: "no_worktree", message: "This task's changes were cleaned up. Open the PR on GitHub to see them." }, 409);
    }
    const repo = manager.repo(task.repoId);
    return c.json(await structuredDiff(task.worktreePath, repo.defaultBranch));
  });

  routes.post("/:id/messages", async (c) => {
    const text = await readText(c);
    return c.json(await manager.handleTaskMessage(c.req.param("id"), text), 201);
  });

  routes.post("/:id/merge", async (c) => c.json({ task: await manager.merge(c.req.param("id")) }));
  routes.post("/:id/reject", async (c) => c.json({ task: await manager.reject(c.req.param("id")) }));
  routes.post("/:id/fix-conflicts", async (c) => c.json({ task: await manager.fixConflicts(c.req.param("id")) }));
  routes.post("/:id/stop", async (c) => c.json({ task: await manager.stop(c.req.param("id")) }));

  return routes;
}

/** Reads `{ "text": "..." }` from the request body, or throws a 400. */
export async function readText(c: Context): Promise<string> {
  const body = (await c.req.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) throw new TaskError(400, 'Body must be JSON like {"text": "..."}');
  return text;
}
