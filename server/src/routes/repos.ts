// routes/repos.ts: the /repos endpoints. In M0 that's just the list.
//
// Each route file exports a small Hono app ("sub-router") that app.ts mounts
// under a path. This keeps each feature's routes in one place as the API grows.

import { Hono } from "hono";
import type { Config } from "../config.js";
import type { Db } from "../db/index.js";
import { listRepos } from "../db/repos.js";

export function repoRoutes(db: Db, config: Config): Hono {
  const routes = new Hono();

  // GET /repos: the conversation list on the app's home screen.
  // Returns an array, ordered as in repos.json.
  routes.get("/", (c) => {
    const activeIds = config.repos.map((repo) => repo.id);
    return c.json(listRepos(db, activeIds));
  });

  return routes;
}
