// config.ts: everything the server needs to know about its environment.
//
// There are two sources:
//   1. Environment variables (from server/.env, loaded by Node's built-in
//      `--env-file` flag; see the npm scripts in package.json). These hold
//      secrets and machine-specific settings.
//   2. repos.json (optional): repos to seed on startup. Each repo becomes
//      one "conversation" in the iOS app. Repos can also be added from the
//      app; the database is the source of truth (see db/repos.ts).
//
// We validate both up front and fail fast with a readable message. Crashing
// at startup with "AUTH_TOKEN is missing" is much better than a confusing
// error the first time the phone tries to connect.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** One repo from repos.json. Field names match the JSON file (camelCase). */
export interface RepoConfig {
  id: string; // URL-safe id, e.g. "hope-drone"; used in API paths like /repos/hope-drone
  displayName: string; // what the app shows as the conversation name
  path: string; // absolute path to the main checkout on this machine
  remote: string; // git remote URL (used for PRs from M3 on)
  defaultBranch: string; // usually "main"; PRs target this branch
  defaultAgent: AgentName; // who gets a message with no @mention
  testCommand?: string; // optional; agents are told to run it (M1+)
}

export interface Config {
  port: number;
  host: string;
  authToken: string;
  dbPath: string; // absolute
  reposConfigPath: string; // absolute
  repos: RepoConfig[]; // seed only; use RepoRegistry for the live list
  worktreesDir: string; // absolute; each task gets <worktreesDir>/<repoId>/<taskId>
  logsDir: string; // absolute; logs/<taskId>.log, read by `npm run watch`
  githubToken: string | null; // null = no PRs (tasks stop at "in_review" with a local diff)
  githubWebhookSecret: string | null; // null = webhook endpoint disabled (laptop mode polls)
  prPollSeconds: number;
  maxConcurrentRuns: number;
  // Runaway guards. maxTurns: Claude stops after this many model replies.
  // runTimeoutMs: any agent is stopped (as an error) after working this long;
  // time spent waiting for my answer doesn't count.
  maxTurns: number;
  runTimeoutMs: number;
  progressThrottleSeconds: number;
  ntfy: { url: string; topic: string } | null; // null = notifications off
  demoTerminals: boolean;
  demoTerminalAutocloseSeconds: number;
  // Optional: which Claude Code login the agent uses. Only needed if you keep
  // several Claude configs on this machine (CLAUDE_CONFIG_DIR).
  claudeConfigDir: string | null;
  cloneDir: string; // where repos added from GitHub/URL get cloned (~/agentchat-repos)
  localRepoDirs: string[]; // folders scanned for "On this Mac" (depth 2)
  cursorBin: string; // Cursor CLI binary name ("agent" per Cursor's docs)
  codexBin: string;
}

// The agents the server knows about (each has an adapter in src/agents/).
export const KNOWN_AGENTS = ["claude", "cursor", "codex"] as const;
export type AgentName = (typeof KNOWN_AGENTS)[number];

// Repo ids end up in URLs and (later) branch/worktree names, so keep them
// boring: lowercase letters, digits and dashes.
const REPO_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

// The PLACEHOLDER value from .env.example. If someone copies the example and
// forgets to change it, the server would be "protected" by a public password.
const PLACEHOLDER_TOKEN = "replace-me";

/**
 * Thrown for any config problem. index.ts catches it and prints just the
 * message (no stack trace), because the stack isn't useful for "fix your .env".
 */
export class ConfigError extends Error {}

/**
 * Builds the Config from an env object (defaults to process.env).
 * Taking `env` as a parameter lets tests pass a fake environment instead of
 * mutating the real process.env.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Relative paths in .env (like "./repos.json") are relative to the server/
  // folder, because that's where the npm scripts run from.
  const baseDir = process.cwd();

  const authToken = requireEnv(env, "AUTH_TOKEN");
  if (authToken === PLACEHOLDER_TOKEN || authToken.length < 16) {
    throw new ConfigError(
      "AUTH_TOKEN must be a long random string (at least 16 chars). Generate one with: openssl rand -hex 32",
    );
  }

  const reposConfigPath = path.resolve(baseDir, env.REPOS_CONFIG ?? "./repos.json");

  return {
    port: parsePort(env.PORT ?? "3000"),
    // "::" = every interface, IPv6 *and* IPv4 (Node makes an IPv6 socket
    // dual-stack, so IPv4 clients arrive as ::ffff:a.b.c.d). That covers
    // Wi-Fi, Tailscale, and IPv6-only networks like an iPhone hotspot, where
    // the phone reaches the Mac as http://<name>.local:3000.
    // "0.0.0.0" would be IPv4 only. Set HOST to your Tailscale IP to make the
    // server reachable *only* over Tailscale (PRD section 9).
    host: env.HOST?.trim() || "::",
    authToken,
    dbPath: path.resolve(baseDir, env.DB_PATH ?? "./data/agentchat.db"),
    reposConfigPath,
    repos: loadRepos(reposConfigPath),
    // Outside this repo on purpose: Claude Code reads CLAUDE.md files from
    // every parent folder of where it runs, so worktrees under agentchat/
    // would hand every agent *this* project's instructions.
    worktreesDir: expandHome(env.WORKTREES_DIR?.trim() || "~/agentchat-worktrees"),
    logsDir: path.resolve(baseDir, env.LOGS_DIR ?? "../logs"),
    githubToken: optionalSecret(env.GITHUB_TOKEN),
    githubWebhookSecret: optionalSecret(env.GITHUB_WEBHOOK_SECRET),
    prPollSeconds: positiveInt(env, "PR_POLL_SECONDS", 180),
    maxConcurrentRuns: positiveInt(env, "MAX_CONCURRENT_RUNS", 3),
    maxTurns: positiveInt(env, "MAX_TURNS", 200),
    runTimeoutMs: positiveInt(env, "RUN_TIMEOUT_MINUTES", 60) * 60_000,
    progressThrottleSeconds: positiveInt(env, "PROGRESS_THROTTLE_SECONDS", 15),
    ntfy: optionalSecret(env.NTFY_TOPIC)
      ? { url: (env.NTFY_URL ?? "https://ntfy.sh").replace(/\/$/, ""), topic: env.NTFY_TOPIC!.trim() }
      : null,
    // Demo terminals use macOS's Terminal app, so they're forced off elsewhere.
    demoTerminals: env.DEMO_TERMINALS === "true" && process.platform === "darwin",
    demoTerminalAutocloseSeconds: nonNegativeInt(env, "DEMO_TERMINAL_AUTOCLOSE_SECONDS", 0),
    claudeConfigDir: parseClaudeConfigDir(env.CLAUDE_CONFIG_DIR),
    cloneDir: expandHome(env.CLONE_DIR?.trim() || "~/agentchat-repos"),
    // Comma-separated. Defaults to the usual places code lives on a Mac.
    localRepoDirs: (env.LOCAL_REPO_DIRS?.trim() || "~/code,~/Downloads")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean)
      .map(expandHome),
    cursorBin: env.CURSOR_BIN?.trim() || "agent",
    codexBin: env.CODEX_BIN?.trim() || "codex",
  };
}

/**
 * CLAUDE_CONFIG_DIR: unset or empty → null (use the default ~/.claude login).
 * It must be absolute: a relative (or empty!) path is resolved against the
 * agent's working directory, i.e. the task's worktree. The Claude CLI would
 * then write its config, caches and session transcripts *into the repo*,
 * and the server would commit them.
 */
function parseClaudeConfigDir(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const expanded = value.startsWith("~/") ? path.join(process.env.HOME ?? "", value.slice(2)) : value;
  if (!path.isAbsolute(expanded)) {
    throw new ConfigError(`CLAUDE_CONFIG_DIR must be an absolute path (or empty), got "${value}"`);
  }
  return expanded;
}

/**
 * Startup warnings for settings that work but are risky. Returned (not
 * printed) so index.ts decides how to show them and tests can check them.
 */
export function configWarnings(config: Pick<Config, "host" | "worktreesDir">, serverDir = process.cwd()): string[] {
  const warnings: string[] = [];
  if (config.host === "::" || config.host === "0.0.0.0") {
    warnings.push(
      `HOST=${config.host} listens on every network (plain HTTP). Anyone on the same Wi-Fi who sees the token can run agents on this Mac. ` +
        `Set HOST to your Tailscale IP (100.x.y.z) to be reachable only over Tailscale.`,
    );
  }
  // The AgentChat repo itself = the folder above server/.
  const agentchatRepo = path.resolve(serverDir, "..");
  if (config.worktreesDir === agentchatRepo || config.worktreesDir.startsWith(agentchatRepo + path.sep)) {
    warnings.push(
      `WORKTREES_DIR (${config.worktreesDir}) is inside the AgentChat repo, so agents may read AgentChat's own CLAUDE.md. ` +
        `Use a folder outside it, e.g. WORKTREES_DIR=~/agentchat-worktrees (existing tasks keep their old paths).`,
    );
  }
  return warnings;
}

/** "~/code" → "/Users/you/code". Relative paths resolve against server/. */
function expandHome(value: string): string {
  if (value === "~") return process.env.HOME ?? value;
  if (value.startsWith("~/")) return path.join(process.env.HOME ?? "", value.slice(2));
  return path.resolve(process.cwd(), value);
}

/** Empty or still the "replace-me" placeholder → treat as not configured. */
function optionalSecret(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed !== PLACEHOLDER_TOKEN ? trimmed : null;
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const n = nonNegativeInt(env, name, fallback);
  if (n === 0) throw new ConfigError(`${name} must be at least 1`);
  return n;
}

function nonNegativeInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new ConfigError(`${name} must be a whole number, got "${raw}"`);
  return n;
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new ConfigError(`${name} is missing. Copy server/.env.example to server/.env and fill it in.`);
  }
  return value;
}

function parsePort(raw: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`PORT must be a number between 1 and 65535, got "${raw}"`);
  }
  return port;
}

/** Reads repos.json and checks every entry. Exported so tests can call it directly. */
export function loadRepos(filePath: string): RepoConfig[] {
  // Optional since repos can be added from the app. No file = no seed repos.
  if (!existsSync(filePath)) return [];

  // `unknown` (not `any`) forces us to check the shape before using it.
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new ConfigError(`${filePath} is not valid JSON: ${(err as Error).message}`);
  }

  if (!Array.isArray(parsed)) {
    throw new ConfigError(`${filePath} must contain a JSON array of repos`);
  }

  const repos = parsed.map((entry: unknown, index) => validateRepo(entry, `${filePath}[${index}]`));

  // Duplicate ids would make two conversations collide in the database.
  const seen = new Set<string>();
  for (const repo of repos) {
    if (seen.has(repo.id)) throw new ConfigError(`Duplicate repo id "${repo.id}" in ${filePath}`);
    seen.add(repo.id);
  }

  return repos;
}

function validateRepo(entry: unknown, where: string): RepoConfig {
  if (typeof entry !== "object" || entry === null) {
    throw new ConfigError(`${where} must be an object`);
  }
  // Treat it as a string-keyed bag of unknowns so we can check each field.
  const raw = entry as Record<string, unknown>;

  const str = (key: string, required: boolean): string | undefined => {
    const value = raw[key];
    if (value === undefined && !required) return undefined;
    if (typeof value !== "string" || value.trim() === "") {
      throw new ConfigError(`${where}.${key} must be a non-empty string`);
    }
    return value.trim();
  };

  // The `!` is safe: str(..., true) either returns a string or throws.
  const id = str("id", true)!;
  if (!REPO_ID_PATTERN.test(id)) {
    throw new ConfigError(`${where}.id "${id}" must use only lowercase letters, digits and dashes`);
  }

  const repoPath = str("path", true)!;
  if (!path.isAbsolute(repoPath)) {
    throw new ConfigError(`${where}.path must be an absolute path, got "${repoPath}"`);
  }
  // A missing checkout is only a warning, so you can bring the server up
  // before cloning everything. Starting a task on that repo fails with a
  // clear error instead (see tasks/manager.ts).
  if (!existsSync(repoPath)) {
    console.warn(`[config] warning: repo "${id}" path does not exist yet: ${repoPath}`);
  }

  const defaultAgent = (str("defaultAgent", false) ?? "claude") as AgentName;
  if (!KNOWN_AGENTS.includes(defaultAgent)) {
    throw new ConfigError(`${where}.defaultAgent must be one of ${KNOWN_AGENTS.join(", ")}`);
  }

  return {
    id,
    displayName: str("displayName", false) ?? id,
    path: repoPath,
    remote: str("remote", true)!,
    defaultBranch: str("defaultBranch", false) ?? "main",
    defaultAgent,
    testCommand: str("testCommand", false),
  };
}
