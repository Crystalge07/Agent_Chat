// app.ts: builds the HTTP app (routes + middleware) without starting a server.
//
// Why separate this from index.ts? Hono apps are just objects with a
// `fetch(request) → response` function. Tests can call `app.request(...)`
// directly, with no real port and no network, which keeps them fast and
// avoids "port already in use" problems.

import { Hono } from "hono";
import { requireBearerToken } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db/index.js";
import type { RepoRegistry } from "./db/repos.js";
import type { Store } from "./db/store.js";
import type { RepoAdder } from "./repos/adder.js";
import { repoRoutes, repoSearchRoutes } from "./routes/repos.js";
import { taskRoutes } from "./routes/tasks.js";
import { webhookRoutes } from "./routes/webhooks.js";
import { TaskError, type TaskManager } from "./tasks/manager.js";
import type { PrWatcher } from "./tasks/prWatcher.js";
import { websocketHandler } from "./ws.js";

export interface AppDeps {
  db: Db;
  config: Config;
  store: Store;
  manager: TaskManager;
  registry: RepoRegistry;
  adder: RepoAdder;
  watcher: PrWatcher | null;
}

export function createApp({ db, config, store, manager, registry, adder, watcher }: AppDeps): Hono {
  const app = new Hono();

  // Public: a liveness check so you can confirm the server is up (from the
  // phone's browser, or a script) without the token. It reveals nothing.
  // It's registered *before* the auth middleware, so the middleware never
  // sees it.
  app.get("/health", (c) => c.json({ ok: true }));

  // Also public, but verified by GitHub's HMAC signature instead (see the file).
  app.route("/webhooks", webhookRoutes(config.githubWebhookSecret, watcher));

  // Everything registered after this line requires the bearer token.
  // "*" means "every path".
  app.use("*", requireBearerToken(config.authToken));

  app.get("/ws", websocketHandler());
  app.route("/repos", repoRoutes(db, store, manager, registry, adder));
  app.route("/", repoSearchRoutes(adder)); // GET /github/repos, GET /local-repos
  app.route("/tasks", taskRoutes(store, manager));

  // "Stop all" in the app's settings.
  app.post("/stop-all", async (c) => c.json({ stopped: await manager.stopAll() }));

  // Unknown paths get JSON instead of Hono's default plain-text 404, so the
  // app can always decode error responses the same way.
  app.notFound((c) => c.json({ error: "not_found" }, 404));

  // Expected failures (TaskError) carry their own status + a message the app
  // can show as-is. Anything else is a bug: log it, send a generic 500.
  app.onError((err, c) => {
    if (err instanceof TaskError) return c.json({ error: "task_error", message: err.message }, err.status);
    console.error("[http] unhandled error:", err);
    return c.json({ error: "internal_error", message: "Something went wrong on the server." }, 500);
  });

  return app;
}
