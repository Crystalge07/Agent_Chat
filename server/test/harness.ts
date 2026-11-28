// harness.ts: shared test setup. A full app (real database, real git, real
// task manager) with fake agents, so tests run in milliseconds and never
// call a real model.

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import type { AgentRegistry } from "../src/agents/index.js";
import type { AgentAdapter, AgentEvent, RunOptions } from "../src/agents/types.js";
import type { AgentName, Config, RepoConfig } from "../src/config.js";
import { openDatabase, type Db } from "../src/db/index.js";
import { RepoRegistry, syncRepos } from "../src/db/repos.js";
import type { GitHubRepoSource, PullRequestApi } from "../src/github.js";
import { RepoAdder } from "../src/repos/adder.js";
import { Store } from "../src/db/store.js";
import type { Notification, Notifier } from "../src/notifier.js";
import { TaskLog } from "../src/taskLog.js";
import { TaskManager } from "../src/tasks/manager.js";

export const TOKEN = "test-token-0123456789abcdef";
export const AUTH = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };

/** A fake agent whose behavior each test scripts with a function. */
export class FakeAgent implements AgentAdapter {
  readonly supportsQuestions = true;
  readonly displayName: string;
  runs: RunOptions[] = [];
  script: (opts: RunOptions) => AsyncGenerator<AgentEvent> = async function* () {
    yield { type: "done", summary: "TITLE: Nothing\nSUMMARY: Did nothing.\nTESTS: not_run" };
  };

  constructor(readonly name: AgentName) {
    this.displayName = name[0]!.toUpperCase() + name.slice(1);
  }

  run(opts: RunOptions): AsyncIterable<AgentEvent> {
    this.runs.push(opts);
    return this.script(opts);
  }
}

export class RecordingNotifier implements Notifier {
  sent: Notification[] = [];
  async send(n: Notification): Promise<void> {
    this.sent.push(n);
  }
}

/** Creates a real git repo with one commit on main (no remote). */
export function makeGitRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "agentchat-repo-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(path.join(dir, "flight.py"), "ALTITUDE = 10\n\ndef takeoff():\n    return ALTITUDE\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return dir;
}

export function makeHarness(
  repos: RepoConfig[],
  existingDb?: Db,
  overrides: Partial<Config> = {},
  github: GitHubRepoSource | null = null,
  prApi: PullRequestApi | null = null, // a fake GitHub for the PR path (see taskflow.test.ts)
) {
  const scratch = mkdtempSync(path.join(tmpdir(), "agentchat-"));
  const config: Config = {
    port: 0,
    host: "127.0.0.1",
    authToken: TOKEN,
    dbPath: ":memory:",
    reposConfigPath: "(test)",
    repos,
    worktreesDir: path.join(scratch, "worktrees"),
    logsDir: path.join(scratch, "logs"),
    githubToken: null,
    githubWebhookSecret: null,
    prPollSeconds: 180,
    maxConcurrentRuns: 3,
    maxTurns: 200,
    runTimeoutMs: 60 * 60_000,
    progressThrottleSeconds: 15,
    ntfy: null,
    demoTerminals: false,
    demoTerminalAutocloseSeconds: 0,
    claudeConfigDir: null,
    cloneDir: path.join(scratch, "clones"),
    localRepoDirs: [path.join(scratch, "code")],
    cursorBin: "agent",
    codexBin: "codex",
    ...overrides,
  };
  const db = existingDb ?? openDatabase(":memory:");
  if (!existingDb) syncRepos(db, repos);
  const store = new Store(db);
  const registry = new RepoRegistry(db);
  const agents = { claude: new FakeAgent("claude"), cursor: new FakeAgent("cursor"), codex: new FakeAgent("codex") };
  const notifier = new RecordingNotifier();
  const manager = new TaskManager({
    config,
    store,
    repos: registry,
    agents: agents as AgentRegistry,
    notifier,
    github: prApi,
    log: new TaskLog(config.logsDir),
    demo: null,
  });
  const adder = new RepoAdder(config, registry, store, github);
  const app = createApp({ db, config, store, manager, registry, adder, watcher: null });
  return { app, db, store, manager, agents, notifier, config, registry, scratch };
}

/** Polls until `check` passes (runs happen in the background). */
export async function eventually(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 20));
  }
}
