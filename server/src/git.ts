// git.ts: every git command the server runs, in one place.
//
// We shell out to the real `git` binary (no library). It's what the agents
// use too, and its behavior is exactly what you'd see in your own terminal.
//
// Guardrails enforced here (PRD section 9):
//  - Worktrees live outside the main checkout, so agents never touch it.
//  - `push` refuses any branch that doesn't start with "agent/", so nothing
//    can ever be pushed to main from this server.

import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DiffStats } from "./db/store.js";

// promisify turns Node's callback-style execFile into one that returns a
// Promise, so we can `await` it. execFile (not exec) passes arguments as an
// array straight to git, with no shell, so a branch or file name can never
// be interpreted as shell syntax.
const execFileAsync = promisify(execFile);

export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message);
  }
}

// ---------- GitHub HTTPS auth ----------
//
// Repos cloned from the app use https://github.com/... remotes, so fetch and
// push need credentials. We hand git the GITHUB_TOKEN as an HTTP header via
// GIT_CONFIG_* environment variables: it applies to this one command only,
// is sent only to https://github.com/, is never written to .git/config, and
// doesn't show up in `ps` (unlike a `-c` argument or a token in the URL).
// SSH remotes (git@github.com:...) ignore it and use your SSH key as before.
let githubAuthEnv: Record<string, string> = {};

export function setGitHubToken(token: string | null): void {
  githubAuthEnv = token
    ? {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      }
    : {};
}

function gitEnv(): NodeJS.ProcessEnv {
  // Never let git stop and wait for input (editor, credentials prompt).
  return { ...process.env, ...githubAuthEnv, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" };
}

/** Runs `git <args>` in `cwd` and returns stdout. Throws GitError on failure. */
export async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      maxBuffer: 64 * 1024 * 1024, // diffs can be big
      env: gitEnv(),
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new GitError(`git ${args.join(" ")} failed: ${(e.stderr ?? e.message).trim()}`, e.stderr ?? "");
  }
}

/** Like git(), but returns null instead of throwing (for "does X exist?" checks). */
async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return await git(cwd, args);
  } catch {
    return null;
  }
}

// ---------- repos (adding from the app) ----------

/** True if `dir` is a git checkout (has a .git folder, or a .git file for worktrees). */
export function isGitRepo(dir: string): boolean {
  return existsSync(path.join(dir, ".git"));
}

/** origin's URL, or "" if the repo has no origin remote. */
export async function originUrl(repoPath: string): Promise<string> {
  return (await tryGit(repoPath, ["remote", "get-url", "origin"]))?.trim() ?? "";
}

/**
 * The repo's default branch, best guess first:
 *  1. what origin's HEAD points at (set by `git clone`),
 *  2. a branch called main or master that exists,
 *  3. the checked-out branch, else "main".
 * The checked-out branch is last on purpose: a folder added from "On this
 * Mac" may be sitting on a feature branch, and PRs would then target it.
 */
export async function detectDefaultBranch(repoPath: string): Promise<string> {
  const originHead = (await tryGit(repoPath, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]))?.trim();
  if (originHead?.startsWith("origin/")) return originHead.slice("origin/".length);
  for (const name of ["main", "master"]) {
    const exists = (await tryGit(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) ?? (await tryGit(repoPath, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`]));
    if (exists) return name;
  }
  const current = (await tryGit(repoPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim();
  return current || "main";
}

export interface CloneProgress {
  phase: string; // "Receiving objects", "Resolving deltas", …
  percent: number; // 0–100 for this phase
}

/**
 * `git clone` with live progress. git prints progress to stderr as lines
 * like "Receiving objects:  45% (450/1000)", redrawn with \r, so we split
 * on both \r and \n and parse each piece.
 */
export function cloneRepo(url: string, dest: string, onProgress: (p: CloneProgress) => void): Promise<void> {
  mkdirSync(path.dirname(dest), { recursive: true });
  return new Promise((resolve, reject) => {
    // `--` ends option parsing, so a URL starting with "-" can't be read as a flag.
    const child = spawn("git", ["clone", "--progress", "--", url, dest], { env: gitEnv(), stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-2000);
      for (const progress of parseCloneProgress(text)) onProgress(progress);
    });
    child.on("error", (err) => reject(new GitError(`git clone failed: ${err.message}`, "")));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new GitError(`git clone failed: ${lastLines(tail)}`, tail));
    });
  });
}

/** Pulls "Receiving objects:  45% (450/1000)"-style updates out of a chunk of git's stderr. */
export function parseCloneProgress(chunk: string): CloneProgress[] {
  const updates: CloneProgress[] = [];
  for (const piece of chunk.split(/[\r\n]/)) {
    const match = /^(?:remote: )?([A-Za-z ]+):\s+(\d+)%/.exec(piece.trim());
    if (match) updates.push({ phase: match[1]!.trim(), percent: Number(match[2]) });
  }
  return updates;
}

function lastLines(text: string): string {
  return text.split(/[\r\n]/).map((l) => l.trim()).filter(Boolean).slice(-2).join(" ") || "unknown error";
}

// ---------- worktrees ----------

/** The branch name for a task: agent/<agent>/<task-id> (PRD 3). */
export function branchName(agent: string, taskId: string): string {
  return `agent/${agent}/${taskId}`;
}

/**
 * The ref we compare against and rebase onto. Prefer the remote's copy
 * (origin/main), because that's what the PR merges into; fall back to the
 * local branch for repos with no remote.
 */
export async function baseRef(repoPath: string, defaultBranch: string): Promise<string> {
  const remote = `origin/${defaultBranch}`;
  return (await tryGit(repoPath, ["rev-parse", "--verify", "--quiet", remote])) ? remote : defaultBranch;
}

/** Fetches the default branch so a new task starts from the latest main. Offline is fine. */
export async function fetchDefault(repoPath: string, defaultBranch: string): Promise<void> {
  await tryGit(repoPath, ["fetch", "--quiet", "origin", defaultBranch]);
}

/**
 * Creates <worktreesDir>/<repoId>/<taskId> on a new branch from the latest
 * default branch. Returns the worktree path and the commit it started from.
 */
export async function createWorktree(opts: {
  repoPath: string;
  defaultBranch: string;
  worktreesDir: string;
  repoId: string;
  taskId: string;
  branch: string;
}): Promise<{ worktreePath: string; baseSha: string }> {
  if (!existsSync(path.join(opts.repoPath, ".git"))) {
    throw new GitError(`${opts.repoPath} is not a git checkout (check "path" in repos.json)`, "");
  }
  await fetchDefault(opts.repoPath, opts.defaultBranch);
  const base = await baseRef(opts.repoPath, opts.defaultBranch);
  const baseSha = (await git(opts.repoPath, ["rev-parse", base])).trim();

  const worktreePath = path.join(opts.worktreesDir, opts.repoId, opts.taskId);
  mkdirSync(path.dirname(worktreePath), { recursive: true });
  // `worktree add -b <branch> <dir> <start>`: a second working copy of the
  // same repo, sharing its history, checked out on a brand-new branch.
  await git(opts.repoPath, ["worktree", "add", "-b", opts.branch, worktreePath, baseSha]);
  return { worktreePath, baseSha };
}

/** Removes the worktree folder and its local branch. Safe to call twice. */
export async function removeWorktree(repoPath: string, worktreePath: string | null, branch: string | null): Promise<void> {
  if (worktreePath && existsSync(worktreePath)) {
    await tryGit(repoPath, ["worktree", "remove", "--force", worktreePath]);
  }
  await tryGit(repoPath, ["worktree", "prune"]);
  if (branch?.startsWith("agent/")) await tryGit(repoPath, ["branch", "-D", branch]);
}

// ---------- committing + rebasing ----------

/** True if the worktree has uncommitted changes (including new files). */
export async function hasUncommittedChanges(cwd: string): Promise<boolean> {
  return (await git(cwd, ["status", "--porcelain"])).trim().length > 0;
}

// ---------- files that must never be committed ----------
//
// The server commits with `git add -A` (the agent leaves its work
// uncommitted). If the agent created a .env or a private key and the repo's
// .gitignore doesn't cover it, that would go straight into a pushed branch
// and a PR. So brand-new files with secret-looking names are kept out of
// every commit and every diff, whatever .gitignore says. Files the repo
// already tracks are left alone: that's the repo's own decision.
const SENSITIVE_NAMES: RegExp[] = [
  /^\.env(\..+)?$/, // .env, .env.local, .env.production …
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^\.netrc$/,
  /^credentials(\.json)?$/i,
];
// …except the usual committed templates.
const SAFE_TEMPLATES = /^\.env\.(example|sample|template|dist)$/;

export function isSensitivePath(file: string): boolean {
  const name = path.basename(file);
  return !SAFE_TEMPLATES.test(name) && SENSITIVE_NAMES.some((re) => re.test(name));
}

/**
 * Removes newly added secret-looking files from the index (the file stays on
 * disk; it just isn't staged). Returns what it removed, so the caller can tell me.
 */
async function unstageSensitive(cwd: string): Promise<string[]> {
  // --diff-filter=A: only files that are new compared with HEAD.
  const added = lines(await git(cwd, ["diff", "--cached", "--name-only", "--diff-filter=A"]));
  const sensitive = added.filter(isSensitivePath);
  if (sensitive.length > 0) await git(cwd, ["rm", "--cached", "--quiet", "--", ...sensitive]);
  return sensitive;
}

/**
 * Stages everything except secret-looking new files, and commits.
 * `committed` is false if there was nothing (else) to commit.
 */
export async function commitAll(cwd: string, message: string): Promise<{ committed: boolean; skipped: string[] }> {
  if (!(await hasUncommittedChanges(cwd))) return { committed: false, skipped: [] };
  await git(cwd, ["add", "-A"]);
  const skipped = await unstageSensitive(cwd);
  // `diff --cached --quiet` exits 1 when something is staged, 0 when nothing is.
  const somethingStaged = (await tryGit(cwd, ["diff", "--cached", "--quiet"])) === null;
  if (!somethingStaged) return { committed: false, skipped };
  await git(cwd, ["commit", "--quiet", "-m", message]);
  return { committed: true, skipped };
}

/** True while a rebase is paused on conflicts in this worktree. */
export function isRebaseInProgress(cwd: string, gitDir: string): boolean {
  return existsSync(path.join(gitDir, "rebase-merge")) || existsSync(path.join(gitDir, "rebase-apply"));
}

/** The worktree's private .git directory (worktrees keep theirs elsewhere). */
export async function gitDirOf(cwd: string): Promise<string> {
  return path.resolve(cwd, (await git(cwd, ["rev-parse", "--git-dir"])).trim());
}

/**
 * The repo's shared .git directory. A worktree has a small private git dir
 * (HEAD, index, rebase state) but stores objects and branches in the main
 * checkout's .git. The sandbox needs both paths to let `git add` work.
 */
export async function gitCommonDirOf(cwd: string): Promise<string> {
  return path.resolve(cwd, (await git(cwd, ["rev-parse", "--git-common-dir"])).trim());
}

/** Files git currently marks as conflicted ("unmerged"). */
export async function conflictedFiles(cwd: string): Promise<string[]> {
  return lines(await git(cwd, ["diff", "--name-only", "--diff-filter=U"]));
}

/**
 * Rebases the task branch onto the latest default branch (PRD 4.7).
 * `leaveConflicts`: false → abort on conflict (used before opening a PR);
 * true → stop mid-rebase so an agent can resolve the files (Fix conflicts).
 */
export async function rebaseOntoDefault(
  cwd: string,
  defaultBranch: string,
  opts: { leaveConflicts: boolean },
): Promise<{ ok: true; baseSha: string } | { ok: false; conflicts: string[] }> {
  await tryGit(cwd, ["fetch", "--quiet", "origin", defaultBranch]);
  const base = await baseRef(cwd, defaultBranch);
  const baseSha = (await git(cwd, ["rev-parse", base])).trim();
  try {
    await git(cwd, ["rebase", base]);
    return { ok: true, baseSha };
  } catch {
    const conflicts = await conflictedFiles(cwd);
    if (!opts.leaveConflicts) await tryGit(cwd, ["rebase", "--abort"]);
    return { ok: false, conflicts };
  }
}

/** Trial rebase: which files *would* conflict, without changing anything. */
export async function predictConflicts(cwd: string, defaultBranch: string): Promise<string[]> {
  if (await hasUncommittedChanges(cwd)) return [];
  // Remember exactly where the branch is, so we can put it back. (Not
  // ORIG_HEAD: a no-op rebase doesn't update it, so it could be stale.)
  const before = (await git(cwd, ["rev-parse", "HEAD"])).trim();
  const result = await rebaseOntoDefault(cwd, defaultBranch, { leaveConflicts: false });
  if (result.ok) {
    await git(cwd, ["reset", "--hard", "--quiet", before]);
    return [];
  }
  return result.conflicts;
}

// ---------- pushing ----------

/**
 * Pushes the task branch to origin. Force (with lease) because a rebase
 * rewrites the branch's commits. "--force-with-lease" refuses to overwrite
 * anything we haven't seen, which is the safe kind of force push.
 */
export async function pushBranch(cwd: string, branch: string): Promise<void> {
  // The single most important guardrail in this file.
  if (!branch.startsWith("agent/")) {
    throw new GitError(`refusing to push "${branch}": the server only ever pushes agent/* branches`, "");
  }
  await git(cwd, ["push", "--quiet", "--force-with-lease", "-u", "origin", `${branch}:${branch}`]);
}

export async function hasRemote(repoPath: string): Promise<boolean> {
  return (await tryGit(repoPath, ["remote", "get-url", "origin"])) !== null;
}

// ---------- diffs ----------

/**
 * The merge base: the commit where this branch split off the default branch.
 * Diffing from here (not from main's tip) is what `main...branch` and the
 * GitHub PR show: only this task's changes, not things merged to main since.
 */
async function mergeBase(cwd: string, defaultBranch: string): Promise<string> {
  const base = await baseRef(cwd, defaultBranch);
  return (await git(cwd, ["merge-base", base, "HEAD"])).trim();
}

/**
 * Makes new, untracked files visible to `git diff` without staging their
 * content ("intent to add"). Otherwise a brand-new file the agent created
 * wouldn't appear in the diff until the server commits it.
 */
async function includeUntracked(cwd: string): Promise<void> {
  // Untracked, not-ignored files, minus secret-looking ones: a new .env or
  // key must never show up in the app's diff or be handed to another agent.
  const untracked = lines((await tryGit(cwd, ["ls-files", "--others", "--exclude-standard"])) ?? "").filter((f) => !isSensitivePath(f));
  if (untracked.length > 0) await tryGit(cwd, ["add", "--intent-to-add", "--", ...untracked]);
}

/** Files this task changed so far (committed or not), for the overlap checker. */
export async function changedFiles(cwd: string, defaultBranch: string): Promise<string[]> {
  await includeUntracked(cwd);
  return lines(await git(cwd, ["diff", "--name-only", await mergeBase(cwd, defaultBranch)]));
}

export interface DiffLine {
  type: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}
export interface DiffHunk {
  header: string; // "@@ -40,7 +40,9 @@ def takeoff():"
  lines: DiffLine[];
}
export interface DiffFile {
  path: string;
  oldPath: string | null; // set for renames
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}
export interface StructuredDiff {
  base: string;
  files: DiffFile[];
  stats: DiffStats;
}

/** The task's diff as structured JSON, so the iOS app renders it natively (PRD 4.6). */
export async function structuredDiff(cwd: string, defaultBranch: string): Promise<StructuredDiff> {
  await includeUntracked(cwd);
  const base = await mergeBase(cwd, defaultBranch);
  // -M detects renames; --no-color/--no-ext-diff keep the output parseable
  // regardless of your personal git config.
  const raw = await git(cwd, ["diff", "--no-color", "--no-ext-diff", "-M", base]);
  const files = parseUnifiedDiff(raw);
  return {
    base,
    files,
    stats: {
      filesChanged: files.length,
      additions: files.reduce((n, f) => n + f.additions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
    },
  };
}

/**
 * Parses `git diff` output. The format, per file:
 *   diff --git a/x b/x
 *   (metadata lines: new file mode, rename from, index, ---, +++)
 *   @@ -oldStart,oldCount +newStart,newCount @@ optional context
 *   " " context line / "+" added / "-" removed / "\ No newline at end of file"
 */
export function parseUnifiedDiff(raw: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of raw.split("\n")) {
    if (line.startsWith("diff --git ")) {
      // "diff --git a/old b/new": take the b/ side as the current path.
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      file = {
        path: match?.[2] ?? line,
        oldPath: null,
        status: "modified",
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;

    if (!hunk) {
      // Still in the file's metadata header.
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (line.startsWith("rename from ")) {
        file.status = "renamed";
        file.oldPath = line.slice("rename from ".length);
      } else if (line.startsWith("Binary files")) file.binary = true;
    }

    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;

    if (line.startsWith("+")) {
      hunk.lines.push({ type: "add", oldLine: null, newLine: newLine++, text: line.slice(1) });
      file.additions++;
    } else if (line.startsWith("-")) {
      hunk.lines.push({ type: "del", oldLine: oldLine++, newLine: null, text: line.slice(1) });
      file.deletions++;
    } else if (line.startsWith(" ")) {
      hunk.lines.push({ type: "context", oldLine: oldLine++, newLine: newLine++, text: line.slice(1) });
    }
    // "\ No newline at end of file" and the trailing empty line are skipped.
  }
  return files;
}

/** The commit the worktree's branch is on. */
export async function headSha(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "HEAD"])).trim();
}

// Lines git writes into a file when a merge/rebase conflicts. "=======" is
// left out on purpose: it's also a normal Markdown heading underline.
const CONFLICT_MARKER = /^(<{7}|>{7})( |$)/;

/**
 * Files whose changes (committed or not, compared with main) still contain
 * conflict markers. Used so a half-resolved conflict is never committed,
 * pushed or shown as "Ready for review".
 */
export async function conflictMarkerFiles(cwd: string, defaultBranch: string): Promise<string[]> {
  const diff = await structuredDiff(cwd, defaultBranch);
  return diff.files.filter((f) => f.hunks.some((h) => h.lines.some((l) => l.type === "add" && CONFLICT_MARKER.test(l.text)))).map((f) => f.path);
}

/** A compact text diff for handing context to another agent (PRD 4.4). */
export async function rawDiff(cwd: string, defaultBranch: string, maxChars: number): Promise<string> {
  await includeUntracked(cwd);
  const raw = await git(cwd, ["diff", "--no-color", "--no-ext-diff", await mergeBase(cwd, defaultBranch)]);
  return raw.length > maxChars ? raw.slice(0, maxChars) + "\n… (diff truncated)" : raw;
}

function lines(output: string): string[] {
  return output
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}
