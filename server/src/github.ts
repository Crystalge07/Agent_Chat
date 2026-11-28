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

export type MergeableState = "clean" | "conflicting" | "unknown";

export interface PrState {
  state: "open" | "closed";
  merged: boolean;
  mergeable: MergeableState;
}

export class GitHub {
  private octokit: Octokit;

  constructor(token: string) {
    this.octokit = new Octokit({ auth: token, userAgent: "agentchat-server" });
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
      if (data.merged || data.state === "closed") {
        return { state: data.state as "open" | "closed", merged: data.merged, mergeable: "unknown" };
      }
      if (data.mergeable !== null) {
        return { state: "open", merged: false, mergeable: data.mergeable ? "clean" : "conflicting" };
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return { state: "open", merged: false, mergeable: "unknown" };
  }

  /** Squash-merges (PRD default). Only ever called from my Merge tap. */
  async mergePr(ref: RepoRef, number: number, title: string): Promise<void> {
    await this.octokit.rest.pulls.merge({ ...ref, pull_number: number, merge_method: "squash", commit_title: `${title} (#${number})` });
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
