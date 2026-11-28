// tasks/prWatcher.ts: notices what happens to PRs on GitHub (PRD 4.10).
//
// - Laptop mode: GitHub can't reach the laptop, so we poll every
//   PR_POLL_SECONDS.
// - VM mode: GitHub calls POST /webhooks/github on pull_request + push
//   events, and we check that repo right away. Polling keeps running too, as
//   a safety net.
//
// For each open PR we check: merged on GitHub? closed? or no longer
// mergeable because main moved? The flagged task is always the one that can
// no longer merge cleanly, never the PR that merged first.

import type { Config } from "../config.js";
import type { RepoRegistry } from "../db/repos.js";
import type { Store } from "../db/store.js";
import { parseGitHubRemote, type PullRequestApi } from "../github.js";
import type { TaskManager } from "./manager.js";

export class PrWatcher {
  private timer: NodeJS.Timeout | null = null;
  private checking = new Set<string>(); // repo ids being checked right now

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly repos: RepoRegistry,
    private readonly github: PullRequestApi,
    private readonly manager: TaskManager,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.checkAll(), this.config.prPollSeconds * 1000);
    // unref: this timer alone shouldn't keep the process alive on shutdown.
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async checkAll(): Promise<void> {
    for (const repo of this.repos.list()) await this.checkRepo(repo.id);
  }

  /** Re-checks every open PR in one repo. Overlapping calls for the same repo are skipped. */
  async checkRepo(repoId: string): Promise<void> {
    if (this.checking.has(repoId)) return;
    this.checking.add(repoId);
    try {
      const repo = this.repos.get(repoId);
      const ref = repo && parseGitHubRemote(repo.remote);
      if (!repo || !ref) return;

      const tasks = this.store.listTasks({ repoId, statuses: ["in_review", "conflicted", "done", "stopped", "error"] }).filter((t) => t.prNumber);
      for (const task of tasks) {
        if (this.manager.isActive(task.id)) continue; // an agent is mid-change; check next time
        try {
          const pr = await this.github.getPr(ref, task.prNumber!);
          // getPr can take several seconds (GitHub computing "mergeable").
          // If an agent started on this task meanwhile, or its status
          // changed, acting now could rewind or delete the files the agent
          // is working in. Leave it for the next check.
          if (this.manager.isActive(task.id) || this.store.getTask(task.id)?.status !== task.status) continue;
          if (pr.merged) await this.manager.completeMerged(task, `PR #${task.prNumber} was merged on GitHub.`);
          else if (pr.state === "closed") await this.manager.completeClosedOnGitHub(task);
          else if (pr.mergeable === "conflicting" && task.status === "in_review") await this.manager.flagConflicted(task, "Conflicts with main");
          // …and the way back: conflicted, but GitHub says it merges cleanly now.
          else if (pr.mergeable === "clean" && task.status === "conflicted") await this.manager.clearConflictIfResolved(task, pr.headSha);
        } catch (err) {
          console.warn(`[pr-watcher] ${task.id}: ${(err as Error).message}`);
        }
      }
    } finally {
      this.checking.delete(repoId);
    }
  }

  /** Maps a webhook's "owner/name" to our repo id. */
  repoIdForFullName(fullName: string): string | null {
    const match = this.repos.list().find((r) => {
      const ref = parseGitHubRemote(r.remote);
      return ref && `${ref.owner}/${ref.repo}`.toLowerCase() === fullName.toLowerCase();
    });
    return match?.id ?? null;
  }
}
