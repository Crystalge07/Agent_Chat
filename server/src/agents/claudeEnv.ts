// agents/claudeEnv.ts: the environment the Claude Agent SDK's CLI process runs with.
//
// Getting this wrong fails in confusing ways, so it's built in one place:
//
//  - CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) is the preferred
//    login for a headless server. It's passed through from server/.env.
//  - ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN are removed. If present they
//    take priority over the OAuth login and bill the API instead of the
//    Claude subscription, which is never what this server wants.
//  - CLAUDE_CONFIG_DIR is passed ONLY when set to an absolute path in .env.
//    An empty `CLAUDE_CONFIG_DIR=` line still *defines* the variable as "",
//    and the CLI resolves "" to its working directory: the task's worktree.
//    It then reads a login from there (none: "OAuth session expired") and
//    writes its config, caches and session transcripts into the repo.
//  - Session variables inherited from a parent Claude Code session (if the
//    server was started from inside one) are removed, so the agent doesn't
//    think it's a child of that session.

import type { Config } from "../config.js";

// Variables a running Claude Code session sets for its own children.
const PARENT_SESSION_VARS = [
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
];

// Keys that would override the OAuth login.
const API_KEY_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

// The server's own secrets (from server/.env). An agent never needs them,
// and handing them over would undo every guardrail: with GITHUB_TOKEN an
// agent (or a test script in a cloned repo) could push straight to main,
// and with AUTH_TOKEN it could call this server and approve its own
// permission prompts. Node's --env-file puts .env into process.env, which
// child processes inherit by default, so we have to remove them explicitly.
export const SERVER_SECRET_VARS = ["AUTH_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "GITHUB_WEBHOOK_SECRET", "NTFY_TOPIC"];

/**
 * process.env minus the server's secrets: the base environment for every
 * agent process (Claude, Cursor, Codex).
 */
export function agentBaseEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || SERVER_SECRET_VARS.includes(key)) continue;
    env[key] = value;
  }
  return env;
}

/** The env for the Claude CLI child process. `base` defaults to this process's env. */
export function buildClaudeEnv(config: Pick<Config, "claudeConfigDir">, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(agentBaseEnv(base))) {
    if (key === "CLAUDE_CONFIG_DIR" || PARENT_SESSION_VARS.includes(key) || API_KEY_VARS.includes(key)) continue;
    env[key] = value;
  }
  if (config.claudeConfigDir) env.CLAUDE_CONFIG_DIR = config.claudeConfigDir;
  // Lets `git rebase --continue` run without opening an editor (Fix conflicts).
  env.GIT_EDITOR = "true";
  return env;
}

/**
 * A one-line description of how Claude will authenticate, for the startup
 * log. Never includes a token value.
 */
export function describeClaudeAuth(config: Pick<Config, "claudeConfigDir">, base: NodeJS.ProcessEnv = process.env): string {
  const ignored = API_KEY_VARS.filter((k) => base[k]?.trim());
  const ignoredNote = ignored.length ? ` (ignoring ${ignored.join(", ")}: removed from the agent's env)` : "";
  if (base.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return `CLAUDE_CODE_OAUTH_TOKEN from env${ignoredNote}`;
  if (config.claudeConfigDir) return `stored login in CLAUDE_CONFIG_DIR=${config.claudeConfigDir}${ignoredNote}`;
  return `stored login in the default ~/.claude config (no CLAUDE_CODE_OAUTH_TOKEN set)${ignoredNote}`;
}
