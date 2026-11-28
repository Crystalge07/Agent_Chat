// repos/adder.ts: adding repos from the app (the "New Conversation" sheet).
//
// Three ways in, all ending in the same place (a row in the repos table +
// a "· ready" system bubble in the new chat):
//   { github: "owner/name" } → look it up via the API, clone it (or reuse a local copy)
//   { url: "https://…" }     → GitHub URLs behave like the above; others are cloned as-is
//   { path: "/Users/…" }     → a git checkout already on this Mac; nothing is cloned
//
// "Reuse a local copy" means: if this repo is already registered, or a
// checkout with the same GitHub origin exists in a scanned folder or the
// clone folder, we use it instead of downloading it again.

import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { Config } from "../config.js";
import type { RepoRegistry, RepoSource } from "../db/repos.js";
import type { Store } from "../db/store.js";
import { bus } from "../events.js";
import { cloneRepo, detectDefaultBranch, isGitRepo, originUrl } from "../git.js";
import { parseGitHubRemote, type GitHubRepoInfo, type GitHubRepoSource, type RepoRef } from "../github.js";
import { TaskError } from "../tasks/manager.js";

export type AddRepoInput = { github: string } | { url: string } | { path: string };

export interface AddRepoResult {
  repoId: string;
  cloned: boolean; // a fresh `git clone` happened
  existing: boolean; // it was already in the list (nothing new added)
}

export interface LocalRepo {
  path: string;
  name: string;
  remote: string;
  repoId: string | null; // set if already added
}

// Folders never worth descending into while scanning for repos.
const SKIP_DIRS = new Set(["node_modules", "Library", "Applications", "Pictures", "Music", "Movies"]);

export class RepoAdder {
  // Two taps on the same repo shouldn't start two clones into one folder.
  private readonly inFlight = new Map<string, Promise<AddRepoResult>>();

  constructor(
    private readonly config: Config,
    private readonly registry: RepoRegistry,
    private readonly store: Store,
    private readonly github: GitHubRepoSource | null,
  ) {}

  // ---------- GET /github/repos ----------

  async listGitHub(query: string): Promise<Array<GitHubRepoInfo & { repoId: string | null }>> {
    if (!this.github) throw new TaskError(400, "Set GITHUB_TOKEN in server/.env to list your GitHub repos.");
    const q = query.trim().toLowerCase();
    const repos = await this.github.listRepos();
    return repos
      .filter((r) => !q || r.fullName.toLowerCase().includes(q) || (r.description ?? "").toLowerCase().includes(q))
      .map((r) => ({ ...r, repoId: this.registeredGitHubRepo({ owner: r.owner, repo: r.name }) }));
  }

  // ---------- GET /local-repos ----------

  /**
   * Git checkouts in LOCAL_REPO_DIRS (and the clone folder), up to two
   * levels deep: ~/code/hope-drone and ~/code/work/hope-drone both count.
   * We stop at the first .git we find (no repos-inside-repos), and skip
   * hidden folders (that also skips our own .worktrees) and node_modules.
   */
  async scanLocal(query = ""): Promise<LocalRepo[]> {
    const found = new Set<string>();
    for (const root of [...this.config.localRepoDirs, this.config.cloneDir]) collectRepos(root, 2, found);
    const q = query.trim().toLowerCase();
    const repos: LocalRepo[] = [];
    for (const repoPath of [...found].sort()) {
      const name = path.basename(repoPath);
      if (q && !repoPath.toLowerCase().includes(q)) continue;
      const known = this.registry.findByPath(repoPath);
      repos.push({ path: repoPath, name, remote: await originUrl(repoPath), repoId: known && !known.removed ? known.repo.id : null });
    }
    return repos;
  }

  // ---------- POST /repos ----------

  /** Adds a repo. `cloneId` (from the app) tags the live progress events. */
  add(input: AddRepoInput, cloneId?: string): Promise<AddRepoResult> {
    const key = JSON.stringify(input);
    const running = this.inFlight.get(key);
    if (running) return running;
    const promise = this.addNow(input, cloneId).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return promise;
  }

  private async addNow(input: AddRepoInput, cloneId?: string): Promise<AddRepoResult> {
    if ("path" in input) return this.addLocal(input.path);
    if ("github" in input) {
      const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(input.github.trim());
      if (!match) throw new TaskError(400, 'GitHub repo must look like "owner/name".');
      return this.addGitHub({ owner: match[1]!, repo: match[2]!.replace(/\.git$/, "") }, cloneId);
    }
    const url = validateCloneUrl(input.url);
    const ref = parseGitHubRemote(url);
    // GitHub URL + a token → same path as picking it from the list (private repos work).
    if (ref && this.github) return this.addGitHub(ref, cloneId);
    return this.addFromUrl(url, cloneId);
  }

  private async addGitHub(ref: RepoRef, cloneId?: string): Promise<AddRepoResult> {
    if (!this.github) throw new TaskError(400, "Set GITHUB_TOKEN in server/.env to add GitHub repos.");

    // Already in the list → nothing to do. (A *removed* one is restored by
    // register() below, because its checkout path is found again.)
    const already = this.registeredGitHubRepo(ref);
    if (already) return { repoId: already, cloned: false, existing: true };

    let info: GitHubRepoInfo;
    try {
      info = await this.github.getRepo(ref);
    } catch {
      throw new TaskError(404, `GitHub repo ${ref.owner}/${ref.repo} not found (or your token can't see it).`);
    }

    // "Is this checkout that repo?" Its origin is the GitHub repo, or exactly the clone URL.
    const isThisRepo = (remote: string) => sameGitHubRepo(remote, ref) || remote === info.cloneUrl;

    // Already in the list under its clone URL (covers non-standard remotes).
    const registered = this.registry.list().find((r) => r.remote === info.cloneUrl);
    if (registered) return { repoId: registered.id, cloned: false, existing: true };

    // A copy in our clone folder (e.g. cloned before, then the repo was removed)?
    const plain = path.join(this.config.cloneDir, info.name);
    if (isGitRepo(plain) && isThisRepo(await originUrl(plain))) {
      return this.register(plain, info.name, "github", `Using existing copy at ${tildify(plain)} · ready`, false, info.defaultBranch);
    }

    // A checkout of this repo elsewhere on the Mac (~/code/…)? Use it instead of cloning.
    const local = (await this.scanLocal()).find((r) => isThisRepo(r.remote));
    if (local) return this.register(local.path, info.name, "github", `Using your existing copy at ${tildify(local.path)} · ready`, false, info.defaultBranch);

    // Clone. If <name> is taken by a different repo, use <name>-<owner>.
    const dest = existsSync(plain) ? path.join(this.config.cloneDir, `${info.name}-${info.owner}`) : plain;
    if (existsSync(dest)) throw new TaskError(409, `${tildify(dest)} already exists and is a different repo.`);
    await this.clone(info.cloneUrl, dest, cloneId);
    return this.register(dest, info.name, "github", "Cloned · ready", true, info.defaultBranch);
  }

  private async addFromUrl(url: string, cloneId?: string): Promise<AddRepoResult> {
    const name = path.basename(url.replace(/\/+$/, "")).replace(/\.git$/, "") || "repo";
    const dest = path.join(this.config.cloneDir, name);
    if (isGitRepo(dest)) {
      if ((await originUrl(dest)) === url) return this.register(dest, name, "url", `Using existing copy at ${tildify(dest)} · ready`, false);
      throw new TaskError(409, `${tildify(dest)} already exists and is a different repo.`);
    }
    await this.clone(url, dest, cloneId);
    return this.register(dest, name, "url", "Cloned · ready", true);
  }

  private async addLocal(rawPath: string): Promise<AddRepoResult> {
    // "~/code/x" is fine; "code/x" isn't (relative to what?).
    const expanded = rawPath.trim().replace(/^~(?=\/|$)/, process.env.HOME ?? "~");
    if (!path.isAbsolute(expanded)) throw new TaskError(400, "Path must be absolute, like /Users/you/code/my-repo.");
    const repoPath = path.resolve(expanded);
    if (!existsSync(repoPath) || !statSync(repoPath).isDirectory()) throw new TaskError(400, `No folder at ${repoPath}.`);
    if (!isGitRepo(repoPath)) throw new TaskError(400, `${repoPath} isn't a git repo (no .git).`);
    if (repoPath.startsWith(this.config.worktreesDir + path.sep)) throw new TaskError(400, "That's a task worktree, not a repo.");
    return this.register(repoPath, path.basename(repoPath), "local", "Added · ready", false);
  }

  // ---------- shared steps ----------

  /** Saves the repo (or reuses/restores a row for the same path) and posts the "ready" bubble. */
  /** `defaultBranch`: GitHub's answer when we have it (the most reliable source); otherwise detected from the checkout. */
  private async register(repoPath: string, name: string, source: RepoSource, readyText: string, cloned: boolean, defaultBranch?: string): Promise<AddRepoResult> {
    const known = this.registry.findByPath(repoPath);
    if (known && !known.removed) return { repoId: known.repo.id, cloned: false, existing: true };

    const repo = known
      ? this.registry.restore(known.repo.id)
      : this.registry.add({
          name,
          displayName: displayNameFor(name),
          path: repoPath,
          remote: await originUrl(repoPath),
          defaultBranch: defaultBranch ?? (await detectDefaultBranch(repoPath)),
          defaultAgent: "claude",
          source,
        });

    const message = this.store.addMessage({ repoId: repo.id, taskId: null, author: "system", kind: "system", text: known ? "Added back · ready" : readyText });
    bus.publish({ type: "message.created", data: message });
    bus.publish({ type: "repos.changed", data: { at: Date.now() } });
    return { repoId: repo.id, cloned, existing: false };
  }

  /** The id of an active repo with this GitHub origin, if any. */
  private registeredGitHubRepo(ref: RepoRef): string | null {
    return this.registry.list().find((r) => sameGitHubRepo(r.remote, ref))?.id ?? null;
  }

  private async clone(url: string, dest: string, cloneId?: string): Promise<void> {
    let lastSent = 0;
    try {
      await cloneRepo(url, dest, (p) => {
        // git redraws progress constantly; ~5 updates a second is plenty for a bar.
        if (!cloneId || (Date.now() - lastSent < 200 && p.percent !== 100)) return;
        lastSent = Date.now();
        bus.publish({ type: "repo.clone.progress", data: { cloneId, phase: p.phase, percent: p.percent } });
      });
    } catch (err) {
      throw new TaskError(502, (err as Error).message);
    }
  }
}

/**
 * Only URLs git can clone safely. Rejects anything starting with "-" (would
 * be read as a git option) and transports like ext:: that run commands.
 */
export function validateCloneUrl(raw: string): string {
  const url = raw.trim();
  const ok = /^(https:\/\/|ssh:\/\/|git@[A-Za-z0-9.-]+:|file:\/\/\/)/.test(url) && !/\s/.test(url);
  if (!ok) throw new TaskError(400, "Use an https://, ssh:// or git@host:owner/repo URL.");
  return url;
}

function sameGitHubRepo(remote: string, ref: RepoRef): boolean {
  const other = parseGitHubRemote(remote);
  return !!other && other.owner.toLowerCase() === ref.owner.toLowerCase() && other.repo.toLowerCase() === ref.repo.replace(/\.git$/, "").toLowerCase();
}

/** "hope-drone" → "Hope Drone", for the conversation name. */
export function displayNameFor(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ") || name;
}

function tildify(p: string): string {
  const home = process.env.HOME;
  return home && p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

/** Walks `dir` up to `depth` levels, adding every git checkout to `out`. */
function collectRepos(dir: string, depth: number, out: Set<string>): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return; // missing or unreadable folder (e.g. no ~/code): just skip it
  }
  for (const entry of entries) {
    if (entry.startsWith(".") || SKIP_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    try {
      if (!statSync(full).isDirectory()) continue;
    } catch {
      continue;
    }
    if (isGitRepo(full)) out.add(full);
    else if (depth > 1) collectRepos(full, depth - 1, out);
  }
}
