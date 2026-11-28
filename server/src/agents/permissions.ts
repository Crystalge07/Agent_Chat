// agents/permissions.ts: what an agent may do without asking me.
//
// PRD section 9: "Conservative agent permissions (edit files, run tests).
// Anything else is forwarded to me as a question instead of auto-approved."
// This file is that safe list. Everything not on it goes to my phone.

import path from "node:path";

/** True if `target` (absolute or relative to cwd) is inside the worktree. */
export function isInside(cwd: string, target: string): boolean {
  const resolved = path.resolve(cwd, target);
  const rel = path.relative(cwd, resolved);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// Characters that let one "command" smuggle in another: chaining (; && ||),
// pipes, redirects, subshells, variable expansion, newlines. A command
// containing any of them is never auto-approved, however safe it starts.
const SHELL_META = /[;&|<>`$(){}\\\n\r]/;

// Read-only or worktree-local commands. Matched against the whole command.
const SAFE_COMMANDS: RegExp[] = [
  /^git (status|diff|log|show|branch|rev-parse|ls-files)(\s|$)/,
  /^git add(\s|$)/, // staging is local and reversible
  /^git rebase --(continue|skip|abort)$/, // only used by Fix conflicts (server started the rebase)
  /^(ls|pwd|cat|head|tail|wc|grep|rg|diff|tree|which)(\s|$)/,
];

/**
 * Decides whether a shell command can run without asking.
 * `testCommand` from repos.json is allowed, with extra args (e.g. one test file).
 */
export function isSafeCommand(command: string, testCommand: string | undefined): boolean {
  const cmd = command.trim();
  if (!cmd || SHELL_META.test(cmd)) return false;
  // No arguments that point outside the worktree (absolute paths, ~, ..).
  const args = cmd.split(/\s+/).slice(1);
  if (args.some((a) => a.startsWith("/") || a.startsWith("~") || a.split("/").includes(".."))) return false;
  if (testCommand && (cmd === testCommand || cmd.startsWith(testCommand + " "))) return true;
  return SAFE_COMMANDS.some((re) => re.test(cmd));
}

/** Tools that only read the worktree. Still path-checked. */
export const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS"]);
/** Tools that edit files in the worktree (PRD: "edit files" is allowed). Path-checked. */
export const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** Bookkeeping tools with no side effects outside the agent itself. */
export const HARMLESS_TOOLS = new Set(["TodoWrite", "Task", "Agent", "ExitPlanMode"]);

/** The file/dir a tool call targets, for the inside-the-worktree check. */
export function toolPath(input: Record<string, unknown>): string | null {
  for (const key of ["file_path", "path", "notebook_path"]) {
    const value = input[key];
    if (typeof value === "string" && value) return value;
  }
  return null;
}

/** Interprets my free-text reply to "Allow?" from the phone. */
export function isApproval(reply: string): boolean {
  return /^\s*(allow|yes|y|ok|okay|approve|approved|sure|go|go ahead|do it)\b/i.test(reply);
}
