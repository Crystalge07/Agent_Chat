// config.ts: everything the server needs to know about its environment.
//
// There are two sources:
//   1. Environment variables (from server/.env, loaded by Node's built-in
//      `--env-file` flag; see the npm scripts in package.json). These hold
//      secrets and machine-specific settings.
//   2. repos.json: the list of git repos the agents may work on. Each repo
//      becomes one "conversation" in the iOS app.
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
  defaultAgent: string; // who gets a message with no @mention
  testCommand?: string; // optional; agents are told to run it (M1+)
}

export interface Config {
  port: number;
  host: string;
  authToken: string;
  dbPath: string; // absolute
  reposConfigPath: string; // absolute
  repos: RepoConfig[];
}

// The agents the server knows about. Only "claude" gets an adapter in M1;
// cursor/codex arrive in M5, but they're valid config values already.
const KNOWN_AGENTS = ["claude", "cursor", "codex"];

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
    // 0.0.0.0 = listen on every network interface, so the phone can reach the
    // laptop over Wi-Fi or Tailscale. Set HOST to your Tailscale IP to make
    // the server reachable *only* over Tailscale (PRD section 9).
    host: env.HOST ?? "0.0.0.0",
    authToken,
    dbPath: path.resolve(baseDir, env.DB_PATH ?? "./data/agentchat.db"),
    reposConfigPath,
    repos: loadRepos(reposConfigPath),
  };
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
  if (!existsSync(filePath)) {
    throw new ConfigError(
      `Repos config not found at ${filePath}. Copy server/repos.example.json to server/repos.json and edit it.`,
    );
  }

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
  // Agreed for M0: a missing checkout is only a warning, so you can bring the
  // server up before cloning everything. From M1 on (when tasks create
  // worktrees from this path) it becomes a hard error at task time.
  if (!existsSync(repoPath)) {
    console.warn(`[config] warning: repo "${id}" path does not exist yet: ${repoPath}`);
  }

  const defaultAgent = str("defaultAgent", false) ?? "claude";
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
