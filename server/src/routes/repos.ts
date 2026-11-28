// routes/repos.ts: the /repos endpoints.
//
// Each route file exports a small Hono app ("sub-router") that app.ts mounts
// under a path. This keeps each feature's routes in one place as the API grows.

import { Hono } from "hono";
import type { Config } from "../config.js";
import type { Db } from "../db/index.js";
import { listRepos } from "../db/repos.js";
import type { Store } from "../db/store.js";
import type { TaskManager } from "../tasks/manager.js";
import { readText } from "./tasks.js";

export function repoRoutes(db: Db, config: Config, store: Store, manager: TaskManager): Hono {
  const routes = new Hono();

  // GET /repos: the conversation list on the app's home screen.
  // Returns an array, ordered as in repos.json.
  routes.get("/", (c) => {
    const activeIds = config.repos.map((repo) => repo.id);
    return c.json(listRepos(db, activeIds));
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
