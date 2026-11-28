// github.ts: the few GitHub API calls we need, via Octokit.
//
// Opening, merging and closing PRs happens through the API (not `gh` or git)
// so it works the same on the laptop and on a VM, with a fine-grained token
// scoped to just the registered repos (PRD section 9).

import { Octokit } from "@octokit/rest";

export interface RepoRef {
  owner: string;
  repo: string;
}

/**
 * "git@github.com:me/hope-drone.git" or "https://github.com/me/hope-drone"
 * → { owner: "me", repo: "hope-drone" }. Null for non-GitHub remotes.
 */
export function parseGitHubRemote(remote: string): RepoRef | null {
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return match ? { owner: match[1]!, repo: match[2]! } : null;
}

/** A repo as the "Your GitHub repos" list shows it. */
export interface GitHubRepoInfo {
  fullName: string; // "me/hope-drone"
  name: string;
  owner: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string; // https://github.com/me/hope-drone.git
  updatedAt: string | null;
}

/** The repo operations the "add a repo" flow needs (an interface so tests can fake it). */
export interface GitHubRepoSource {
  listRepos(): Promise<GitHubRepoInfo[]>;
  getRepo(ref: RepoRef): Promise<GitHubRepoInfo>;
}

export type MergeableState = "clean" | "conflicting" | "unknown";

export interface PrState {
  state: "open" | "closed";
  merged: boolean;
  mergeable: MergeableState;
  headSha: string; // the commit the PR's branch points at on GitHub
}

/**
 * The PR operations the task manager and PR watcher use. An interface (not
 * the GitHub class itself) so tests can swap in a fake and exercise the
 * whole push → PR → merge/reject path without the real API.
 */
export interface PullRequestApi {
  openPr(ref: RepoRef, opts: { branch: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }>;
  getPr(ref: RepoRef, number: number): Promise<PrState>;
  mergePr(ref: RepoRef, number: number, title: string, expectedHeadSha: string): Promise<void>;
  closePr(ref: RepoRef, number: number): Promise<void>;
  deleteBranch(ref: RepoRef, branch: string): Promise<void>;
}

export class GitHub implements GitHubRepoSource, PullRequestApi {
  private octokit: Octokit;
  // The repo list barely changes; cache it so typing in the search box
  // doesn't hit GitHub's API on every keystroke.
  private repoCache: { at: number; repos: GitHubRepoInfo[] } | null = null;

  constructor(token: string) {
    this.octokit = new Octokit({ auth: token, userAgent: "agentchat-server" });
  }

  /**
   * Repos this token can see, most recently updated first. Capped at 300:
   * plenty for a picker, and a fine-grained token is scoped to a few anyway.
   */
  async listRepos(): Promise<GitHubRepoInfo[]> {
    if (this.repoCache && Date.now() - this.repoCache.at < 60_000) return this.repoCache.repos;
    const repos: GitHubRepoInfo[] = [];
    // paginate.iterator fetches page after page lazily, so we can stop early.
    for await (const page of this.octokit.paginate.iterator(this.octokit.rest.repos.listForAuthenticatedUser, { sort: "updated", per_page: 100 })) {
      repos.push(...page.data.map(toInfo));
      if (repos.length >= 300) break;
    }
    this.repoCache = { at: Date.now(), repos };
    return repos;
  }

  async getRepo(ref: RepoRef): Promise<GitHubRepoInfo> {
    const { data } = await this.octokit.rest.repos.get({ owner: ref.owner, repo: ref.repo });
    return toInfo(data);
  }

  /** Opens a PR from `branch` into `base`, or returns the one that's already open. */
  async openPr(ref: RepoRef, opts: { branch: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }> {
    const existing = await this.octokit.rest.pulls.list({ ...ref, head: `${ref.owner}:${opts.branch}`, state: "open" });
    const open = existing.data[0];
    if (open) {
      // Same PR, refreshed description (e.g. after "Keep going").
      await this.octokit.rest.pulls.update({ ...ref, pull_number: open.number, title: opts.title, body: opts.body });
      return { number: open.number, url: open.html_url };
    }
    const created = await this.octokit.rest.pulls.create({ ...ref, head: opts.branch, base: opts.base, title: opts.title, body: opts.body });
    return { number: created.data.number, url: created.data.html_url };
  }

  /**
   * GitHub computes `mergeable` in the background after the PR or its base
   * changes, so it's `null` for a few seconds. We retry a handful of times
   * before giving up and saying "unknown".
   */
  async getPr(ref: RepoRef, number: number): Promise<PrState> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data } = await this.octokit.rest.pulls.get({ ...ref, pull_number: number });
      const headSha = data.head.sha;
      if (data.merged || data.state === "closed") {
        return { state: data.state as "open" | "closed", merged: data.merged, mergeable: "unknown", headSha };
      }
      if (data.mergeable !== null) {
        return { state: "open", merged: false, mergeable: data.mergeable ? "clean" : "conflicting", headSha };
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    const { data } = await this.octokit.rest.pulls.get({ ...ref, pull_number: number });
    return { state: "open", merged: false, mergeable: "unknown", headSha: data.head.sha };
  }

  /**
   * Squash-merges (PRD default). Only ever called from my Merge tap.
   * `sha` makes GitHub refuse the merge if the branch moved after we checked
   * it, so what gets merged is exactly the commit I reviewed.
   */
  async mergePr(ref: RepoRef, number: number, title: string, expectedHeadSha: string): Promise<void> {
    await this.octokit.rest.pulls.merge({ ...ref, pull_number: number, merge_method: "squash", commit_title: `${title} (#${number})`, sha: expectedHeadSha });
  }

  async closePr(ref: RepoRef, number: number): Promise<void> {
    await this.octokit.rest.pulls.update({ ...ref, pull_number: number, state: "closed" });
  }

  /** Deletes the remote branch. Agent branches only, as a second guardrail. */
  async deleteBranch(ref: RepoRef, branch: string): Promise<void> {
    if (!branch.startsWith("agent/")) return;
    try {
      await this.octokit.rest.git.deleteRef({ ...ref, ref: `heads/${branch}` });
    } catch {
      // Already gone (e.g. GitHub's "auto-delete head branches" setting). Fine.
    }
  }
}

/** The fields we use from GitHub's repo objects (list and get share them). */
function toInfo(data: {
  full_name: string;
  name: string;
  owner: { login: string };
  description: string | null;
  private: boolean;
  default_branch?: string;
  clone_url?: string;
  updated_at?: string | null;
}): GitHubRepoInfo {
  return {
    fullName: data.full_name,
    name: data.name,
    owner: data.owner.login,
    description: data.description,
    private: data.private,
    defaultBranch: data.default_branch ?? "main",
    cloneUrl: data.clone_url ?? `https://github.com/${data.full_name}.git`,
    updatedAt: data.updated_at ?? null,
  };
}
