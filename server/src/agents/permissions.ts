// agents/permissions.ts: what an agent may do without asking me.
//
// PRD section 9: "Conservative agent permissions (edit files, run tests).
// Anything else is forwarded to me as a question instead of auto-approved."
// This file is that safe list. Everything not on it goes to my phone.

import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

/**
 * True if `target` (absolute or relative to cwd) is inside the worktree.
 * Compares REAL paths (symlinks followed): a repo can contain a link like
 * `keys -> ~/.ssh`, and "keys/id_ed25519" looks inside the worktree by name
 * while the file it opens is not.
 */
export function isInside(cwd: string, target: string): boolean {
  const root = realPathOf(cwd);
  const resolved = realPathOf(path.resolve(cwd, target));
  const rel = path.relative(root, resolved);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * The real path of `p`. A file that doesn't exist yet (Write creating it)
 * has no real path, so resolve its nearest existing parent folder and add
 * the rest back on: a new file under a linked folder is still caught.
 */
function realPathOf(p: string): string {
  let existing = p;
  const rest: string[] = [];
  while (!existsSync(existing) && path.dirname(existing) !== existing) {
    rest.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  try {
    return path.join(realpathSync(existing), ...rest);
  } catch {
    return p;
  }
}

// Characters that let one "command" smuggle in another: chaining (; && ||),
// pipes, redirects, subshells, variable expansion, newlines. A command
// containing any of them is never auto-approved, however safe it starts.
const SHELL_META = /[;&|<>`$(){}\\\n\r]/;

// Read-only or worktree-local commands. Matched against the whole command.
const SAFE_COMMANDS: RegExp[] = [
  /^git (status|diff|log|show|rev-parse|ls-files)(\s|$)/,
  // `git branch` only to *look* at branches. Worktrees share their branches
  // with the main checkout, so `git branch -D x` would delete my own work.
  /^git branch(\s+(--list|-a|-r|-v|-vv|--show-current|--all|--remotes))*$/,
  /^git add(\s|$)/, // staging is local and reversible
  /^git rebase --(continue|skip|abort)$/, // only used by Fix conflicts (server started the rebase)
  /^(ls|pwd|cat|head|tail|wc|grep|rg|diff|tree|which)(\s|$)/,
];

// Flags that turn an otherwise read-only command into something else:
//   git diff/log --output=<file> writes any file; --ext-diff / --textconv
//   run external programs; rg --pre / --pre-glob runs a program on every
//   file it searches. Prefix match, so "--output=x" and "--pre=bash" count.
const DANGEROUS_FLAGS = ["--output", "--ext-diff", "--textconv", "--pre", "--exec", "--upload-pack"];

/**
 * Decides whether a shell command can run without asking.
 * `testCommand` from repos.json is allowed, with extra args (e.g. one test file).
 *
 * Note on the test command: tests are code the agent can edit, so this list
 * alone can't make running them "safe". That's why Claude's Bash commands
 * also run inside the OS sandbox (see claude.ts), which limits writes to the
 * worktree no matter what the command does.
 */
export function isSafeCommand(command: string, testCommand: string | undefined): boolean {
  const cmd = command.trim();
  if (!cmd || SHELL_META.test(cmd)) return false;
  // No arguments that point outside the worktree (absolute paths, ~, ..).
  const args = cmd.split(/\s+/).slice(1);
  if (args.some((a) => a.startsWith("/") || a.startsWith("~") || a.split("/").includes(".."))) return false;
  if (testCommand && (cmd === testCommand || cmd.startsWith(testCommand + " "))) return true;
  if (args.some((a) => DANGEROUS_FLAGS.some((flag) => a.startsWith(flag)))) return false;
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

// The only replies that count as "yes" to a permission prompt.
const APPROVALS = new Set(["allow", "yes", "y", "ok", "okay", "approve", "approved", "sure", "go", "go ahead", "do it", "allow it"]);

/**
 * Interprets my free-text reply to "Allow?" from the phone.
 *
 * The *whole* reply must be a plain yes (ignoring case, spaces and a final
 * "." or "!"). A prefix match would read "ok but don't delete anything" or
 * "okay what does that do?" as approval, and a follow-up I typed at the
 * wrong moment could approve a command I never saw. Anything else is a
 * "no", and the agent gets my text as the reason.
 */
export function isApproval(reply: string): boolean {
  const normalized = reply.trim().toLowerCase().replace(/[.!]+$/, "").replace(/\s+/g, " ");
  return APPROVALS.has(normalized);
}
