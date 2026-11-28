// index.ts: the entry point. Wires config → database → services → HTTP server.
//
// Run it with `npm run dev` (auto-restarts when you save a file) or
// `npm run build && npm start` (compiled JS). Both load server/.env via
// Node's built-in `--env-file` flag, so we don't need the dotenv package.

import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { describeClaudeAuth } from "./agents/claudeEnv.js";
import { createAgents } from "./agents/index.js";
import { createApp } from "./app.js";
import { ConfigError, configWarnings, loadConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { RepoRegistry, syncRepos } from "./db/repos.js";
import { Store } from "./db/store.js";
import { DemoTerminals } from "./demo.js";
import { setGitHubToken } from "./git.js";
import { GitHub } from "./github.js";
import { RepoAdder } from "./repos/adder.js";
import { NoopNotifier, NtfyNotifier } from "./notifier.js";
import { TaskLog } from "./taskLog.js";
import { TaskManager } from "./tasks/manager.js";
import { PrWatcher } from "./tasks/prWatcher.js";

function main(): void {
  const config = loadConfig();
  for (const warning of configWarnings(config)) console.warn(`[config] ⚠️  ${warning}`);

  const db = openDatabase(config.dbPath);
  // repos.json (if any) only seeds the list; repos added in the app live in the DB.
  syncRepos(db, config.repos);
  const registry = new RepoRegistry(db);
  const repos = registry.list();
  console.log(`[db] ${config.dbPath} · ${repos.length} repo(s): ${repos.map((r) => r.id).join(", ") || "(none yet: add one from the app)"}`);

  const store = new Store(db);
  const github = config.githubToken ? new GitHub(config.githubToken) : null;
  // Lets git fetch/push/clone https://github.com remotes with GITHUB_TOKEN.
  setGitHubToken(config.githubToken);
  const manager = new TaskManager({
    config,
    store,
    repos: registry,
    agents: createAgents(config),
    notifier: config.ntfy ? new NtfyNotifier(config.ntfy.url, config.ntfy.topic) : new NoopNotifier(),
    github,
    log: new TaskLog(config.logsDir),
    demo: config.demoTerminals ? new DemoTerminals(process.cwd(), config.demoTerminalAutocloseSeconds) : null,
  });
  manager.recoverAfterRestart();

  const watcher = github ? new PrWatcher(config, store, registry, github, manager) : null;
  watcher?.start();

  const adder = new RepoAdder(config, registry, store, github);
  const app = createApp({ db, config, store, manager, registry, adder, watcher });

  // `serve` adapts Hono (built on the web-standard Request/Response API) to
  // Node's own http server. The `ws` WebSocketServer in "noServer" mode lets
  // the adapter hand it upgrade requests for /ws.
  const wss = new WebSocketServer({ noServer: true });
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host, websocket: { server: wss } }, (info) => {
    // IPv6 addresses need brackets in URLs: http://[::]:3000, not http://:::3000.
    const address = info.family === "IPv6" ? `[${info.address}]` : info.address;
    console.log(`[http] listening on http://${address}:${info.port}${info.address === "::" ? " (IPv4 + IPv6)" : ""}`);
    console.log(
      `[claude] auth: ${describeClaudeAuth(config)}`,
    );
    console.log(
      `[features] PRs: ${github ? "on" : "off (no GITHUB_TOKEN)"} · ntfy: ${config.ntfy ? "on" : "off"} · demo terminals: ${config.demoTerminals ? "on" : "off"} · max runs: ${config.maxConcurrentRuns}`,
    );
  });

  // Ctrl+C (SIGINT) or `kill` (SIGTERM): stop agents, stop taking requests,
  // then close the database so SQLite's write-ahead log is flushed cleanly.
  const shutdown = async (signal: string) => {
    console.log(`[server] ${signal} received, shutting down`);
    watcher?.stop();
    await manager.stopAll();
    wss.close();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    // Don't hang forever on an open connection.
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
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
