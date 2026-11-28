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
import { repoRoutes } from "./routes/repos.js";

export function createApp(db: Db, config: Config): Hono {
  const app = new Hono();

  // Public: a liveness check so you can confirm the server is up (from the
  // phone's browser, or a script) without the token. It reveals nothing.
  // It's registered *before* the auth middleware, so the middleware never
  // sees it.
  app.get("/health", (c) => c.json({ ok: true }));

  // Everything registered after this line requires the bearer token.
  // "*" means "every path".
  app.use("*", requireBearerToken(config.authToken));

  app.route("/repos", repoRoutes(db, config));

  // Unknown paths get JSON instead of Hono's default plain-text 404, so the
  // app can always decode error responses the same way.
  app.notFound((c) => c.json({ error: "not_found" }, 404));

  // Crashes inside a route: log the details here and send the client a
  // generic message (no stack traces over the network).
  app.onError((err, c) => {
    console.error("[http] unhandled error:", err);
    return c.json({ error: "internal_error" }, 500);
  });

  return app;
}
