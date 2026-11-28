// m0.test.ts: checks M0's "done when": with the token you get the repos,
// without it you get 401. Plus config validation and migrations.
//
// Uses Node's built-in test runner (`node:test`), so no test framework
// dependency. `npm test` runs it through tsx, which compiles the TS on the fly.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { makeHarness } from "./harness.js";
import { ConfigError, loadConfig, type RepoConfig } from "../src/config.js";
import { openDatabase } from "../src/db/index.js";
import { syncRepos } from "../src/db/repos.js";

import { TOKEN } from "./harness.js";

const REPOS: RepoConfig[] = [
  {
    id: "hope-drone",
    displayName: "Hope Drone",
    path: "/tmp/hope-drone",
    remote: "git@github.com:me/hope-drone.git",
    defaultBranch: "main",
    defaultAgent: "claude",
    testCommand: "pytest -q",
  },
  {
    id: "sandbox",
    displayName: "Sandbox",
    path: "/tmp/sandbox",
    remote: "git@github.com:me/sandbox.git",
    defaultBranch: "main",
    defaultAgent: "claude",
  },
];

/** A fresh app backed by an in-memory database, so tests don't share state. */
function makeApp(repos: RepoConfig[] = REPOS) {
  const h = makeHarness(repos);
  return { app: h.app, db: h.db };
}

describe("auth", () => {
  it("rejects requests with no token", async () => {
    const res = await makeApp().app.request("/repos");
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "unauthorized" });
  });

  it("rejects a wrong token", async () => {
    const res = await makeApp().app.request("/repos", { headers: { Authorization: "Bearer nope" } });
    assert.equal(res.status, 401);
  });

  it("rejects a non-Bearer scheme even with the right value", async () => {
    const res = await makeApp().app.request("/repos", { headers: { Authorization: `Basic ${TOKEN}` } });
    assert.equal(res.status, 401);
  });

  it("protects unknown paths too (401, not 404)", async () => {
    const res = await makeApp().app.request("/does-not-exist");
    assert.equal(res.status, 401);
  });

  it("leaves /health public", async () => {
    const res = await makeApp().app.request("/health");
    assert.equal(res.status, 200);
  });
});

describe("GET /repos", () => {
  const auth = { headers: { Authorization: `Bearer ${TOKEN}` } };

  it("returns the configured repos, in config order, idle with no messages", async () => {
    const res = await makeApp().app.request("/repos", auth);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), [
      { id: "hope-drone", displayName: "Hope Drone", defaultBranch: "main", defaultAgent: "claude", status: "idle", lastMessage: null, statusTask: null },
      { id: "sandbox", displayName: "Sandbox", defaultBranch: "main", defaultAgent: "claude", status: "idle", lastMessage: null, statusTask: null },
    ]);
  });

  it("includes the latest message as a preview", async () => {
    const { app, db } = makeApp();
    const insert = db.prepare(
      "INSERT INTO messages (id, repo_id, author, kind, text, created_at) VALUES (?, 'sandbox', ?, 'text', ?, ?)",
    );
    insert.run("m1", "me", "older", 1000);
    insert.run("m2", "claude", "newest", 2000);

    const body = (await (await app.request("/repos", auth)).json()) as Array<{ id: string; lastMessage: unknown }>;
    assert.deepEqual(body.find((r) => r.id === "sandbox")?.lastMessage, { author: "claude", text: "newest", createdAt: 2000 });
  });

  it("keeps repos when they leave repos.json (it's only a seed), and a removed repo stays removed", async () => {
    const { db } = makeApp();
    // Restart where repos.json now only lists "sandbox": hope-drone stays (the DB is the source of truth).
    syncRepos(db, [REPOS[1]!]);
    const h = makeHarness([REPOS[1]!], db);
    let body = (await (await h.app.request("/repos", auth)).json()) as Array<{ id: string }>;
    assert.deepEqual(body.map((r) => r.id).sort(), ["hope-drone", "sandbox"]);

    // Swipe-to-delete sandbox, then restart with it still in repos.json: it must not come back.
    h.registry.remove("sandbox");
    syncRepos(db, [REPOS[1]!]);
    body = (await (await h.app.request("/repos", auth)).json()) as Array<{ id: string }>;
    assert.deepEqual(body.map((r) => r.id), ["hope-drone"]);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM repos").get() as { n: number }).n, 2);
  });
});

describe("migrations", () => {
  it("creates all PRD tables and is safe to re-run", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agentchat-"));
    const dbPath = path.join(dir, "nested", "test.db"); // also checks the folder gets created
    openDatabase(dbPath).close();
    const db = openDatabase(dbPath); // second open must not re-run migration 1
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    assert.deepEqual(tables.map((t) => (t as { name: string }).name), ["messages", "repos", "sessions", "tasks"]);
    assert.equal(db.pragma("user_version", { simple: true }), 3);
    db.close();
  });
});

describe("config", () => {
  function writeRepos(content: unknown): string {
    const dir = mkdtempSync(path.join(tmpdir(), "agentchat-"));
    const file = path.join(dir, "repos.json");
    writeFileSync(file, JSON.stringify(content));
    return file;
  }

  it("loads a valid config and fills defaults", () => {
    const file = writeRepos([{ id: "sandbox", path: "/tmp/sandbox", remote: "git@x:y.git" }]);
    const config = loadConfig({ AUTH_TOKEN: TOKEN, REPOS_CONFIG: file, PORT: "4000" });
    assert.equal(config.port, 4000);
    assert.equal(config.host, "::");
    assert.deepEqual(config.repos[0], {
      id: "sandbox", displayName: "sandbox", path: "/tmp/sandbox", remote: "git@x:y.git",
      defaultBranch: "main", defaultAgent: "claude", testCommand: undefined,
    });
  });

  it("refuses a missing or placeholder token", () => {
    const file = writeRepos([]);
    assert.throws(() => loadConfig({ REPOS_CONFIG: file }), ConfigError);
    assert.throws(() => loadConfig({ AUTH_TOKEN: "replace-me", REPOS_CONFIG: file }), ConfigError);
  });

  it("refuses bad repo entries", () => {
    const env = (repos: unknown) => ({ AUTH_TOKEN: TOKEN, REPOS_CONFIG: writeRepos(repos) });
    const ok = { id: "a", path: "/tmp/a", remote: "r" };
    assert.throws(() => loadConfig(env({})), /JSON array/);
    assert.throws(() => loadConfig(env([{ ...ok, id: "Bad Id" }])), /lowercase/);
    assert.throws(() => loadConfig(env([{ ...ok, path: "relative/path" }])), /absolute/);
    assert.throws(() => loadConfig(env([{ ...ok, defaultAgent: "gpt" }])), /defaultAgent/);
    assert.throws(() => loadConfig(env([ok, ok])), /Duplicate/);
    // repos.json is optional now (repos can be added from the app).
    assert.deepEqual(loadConfig({ AUTH_TOKEN: TOKEN, REPOS_CONFIG: "/nope/repos.json" }).repos, []);
  });
});
