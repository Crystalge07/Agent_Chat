// index.ts: the entry point. Wires config → database → HTTP app → server.
//
// Run it with `npm run dev` (auto-restarts when you save a file) or
// `npm run build && npm start` (compiled JS). Both load server/.env via
// Node's built-in `--env-file` flag, so we don't need the dotenv package.

import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { syncRepos } from "./db/repos.js";

function main(): void {
  const config = loadConfig();

  const db = openDatabase(config.dbPath);
  syncRepos(db, config.repos);
  console.log(`[db] ${config.dbPath} · ${config.repos.length} repo(s): ${config.repos.map((r) => r.id).join(", ")}`);

  const app = createApp(db, config);

  // `serve` adapts Hono (built on the web-standard Request/Response API) to
  // Node's own http server.
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`[http] listening on http://${info.address}:${info.port}`);
  });

  // Ctrl+C (SIGINT) or `kill` (SIGTERM): stop taking requests, then close
  // the database so SQLite's write-ahead log is cleanly flushed to the file.
  const shutdown = (signal: string) => {
    console.log(`[server] ${signal} received, shutting down`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

try {
  main();
} catch (err) {
  // Config mistakes get a clean one-line message; anything else is a real
  // bug, so print the full error.
  if (err instanceof ConfigError) {
    console.error(`[config] ${err.message}`);
  } else {
    console.error(err);
  }
  process.exit(1);
}
