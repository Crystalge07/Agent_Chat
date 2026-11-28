// tasks/manager.ts: the heart of the server. It turns chat messages into
// agent runs and walks each task through its lifecycle (PRD 4.10):
//
//   queued → running ⇄ waiting_on_user
//     → agent done: commit → rebase onto main → push → open PR
//          ├─ clean     → in_review → (Merge) → merged
//          └─ conflicts → conflicted → (Fix conflicts) → running → …
//     → (Reject) → PR closed → rejected
//
// Concurrency rules (PRD 4.9):
//  - One agent per task at a time. A second request for a busy task waits in
//    that task's own queue ("Queued behind Claude").
//  - At most MAX_CONCURRENT_RUNS agent runs at once across all repos. Extra
//    runs wait in one global FIFO queue and show their position in the app.

import { existsSync } from "node:fs";
import type { AgentName, Config, RepoConfig } from "../config.js";
import { parseMention, type AgentRegistry } from "../agents/index.js";
import { answerText, parseResult, RESULT_FORMAT_INSTRUCTIONS, type AgentQuestion } from "../agents/types.js";
import type { RepoRegistry } from "../db/repos.js";
import type { Store, Task, Message, TaskStatus } from "../db/store.js";
import { OPEN_STATUSES } from "../db/store.js";
import type { DemoTerminals } from "../demo.js";
import { bus } from "../events.js";
import * as gitOps from "../git.js";
import { parseGitHubRemote, type PullRequestApi } from "../github.js";
import type { Notifier } from "../notifier.js";
import type { TaskLog } from "../taskLog.js";

/** An error with an HTTP status, so routes can return it as-is. */
export class TaskError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502,
    message: string,
  ) {
    super(message);
  }
}

/** One unit of agent work waiting to run. */
interface RunRequest {
  taskId: string;
  agent: AgentName;
  prompt: string;
  kind: "start" | "followup" | "handoff" | "fix";
}

/** Bookkeeping for a run that's currently executing. */
interface ActiveRun {
  agent: AgentName;
  controller: AbortController;
  // Settles when the run (including commit/push/PR and cleanup) is fully
  // over. Reject waits on it so it never races a run that's still publishing.
  done: Promise<void>;
  // Set when the watchdog stopped the run for taking too long, so the task
  // ends as an error ("ran too long") instead of a plain "stopped".
  timedOut: boolean;
}

/** Thrown inside a run when Stop/Reject/timeout aborted it mid-publish. */
class RunAborted extends Error {}

export interface ManagerDeps {
  config: Config;
  store: Store;
  repos: RepoRegistry; // the live repo list (DB-backed; repos.json is only a seed)
  agents: AgentRegistry;
  notifier: Notifier;
  github: PullRequestApi | null; // null when GITHUB_TOKEN isn't set
  log: TaskLog;
  demo: DemoTerminals | null; // null unless DEMO_TERMINALS=true on macOS
}

export class TaskManager {
  private readonly globalQueue: RunRequest[] = [];
  private readonly taskQueues = new Map<string, RunRequest[]>(); // per-task waiting line
  private readonly active = new Map<string, ActiveRun>(); // taskId → running run
  private readonly merging = new Map<string, Promise<Task>>(); // taskId → merge in progress
  // Questions waiting for my reply, oldest first: taskId → functions that
  // hand a reply to the agent. A list, not one slot: Claude can ask two
  // things at once (e.g. two subagents both need a permission), and with a
  // single slot the second question overwrote the first, which then waited
  // forever while holding a run slot.
  private readonly pendingAnswers = new Map<string, Array<(reply: string) => void>>();
  private readonly lastProgressSaved = new Map<string, number>();
  private readonly warnedOverlaps = new Set<string>();
  private readonly lastOverlapCheck = new Map<string, number>(); // taskId → ms

  constructor(private readonly deps: ManagerDeps) {}

  private get store() {
    return this.deps.store;
  }

  // =====================================================================
  // Entry points (called by the HTTP routes)
  // =====================================================================

  /** POST /repos/:id/messages: a new message in a repo's chat starts a new task. */
  async handleRepoMessage(repoId: string, text: string): Promise<{ message: Message; task: Task }> {
    const repo = this.repo(repoId);
    const { agent: mentioned, prompt } = parseMention(text);
    if (!prompt) throw new TaskError(400, "Say what you want done, e.g. \"@Claude fix the takeoff bug\"");
    const agent = mentioned ?? repo.defaultAgent;

    const task = this.store.createTask({ repoId, title: titleFrom(prompt), agent });
    this.publishTask(task);
    const message = this.post({ repoId, taskId: task.id, author: "me", kind: "text", text });
    this.deps.log.write(task.id, { type: "prompt", author: "me", text });

    this.enqueue({ taskId: task.id, agent, prompt, kind: "start" });
    return { message, task: this.store.getTask(task.id)! };
  }

  /**
   * POST /tasks/:id/messages: inside a task. Either answers the agent's
   * pending question, or is a follow-up ("Keep going") / handoff ("@Cursor
   * review what Claude did") that resumes work in the same worktree.
   */
  async handleTaskMessage(taskId: string, text: string): Promise<{ message: Message; task: Task }> {
    const task = this.task(taskId);
    if (task.status === "merged" || task.status === "rejected") {
      throw new TaskError(409, `This task is ${task.status}. Start a new one from the repo chat.`);
    }
    const message = this.post({ repoId: task.repoId, taskId, author: "me", kind: "text", text });

    // 1) The agent is waiting on me: this message answers the oldest open question.
    const waiting = this.pendingAnswers.get(taskId);
    if (waiting?.length) {
      const answer = waiting.shift()!;
      if (waiting.length === 0) this.pendingAnswers.delete(taskId);
      this.deps.log.write(taskId, { type: "answer", text });
      // Still "Needs you" while more questions are open.
      this.setTask(taskId, { status: waiting.length > 0 ? "waiting_on_user" : "running" });
      answer(text);
      return { message, task: this.store.getTask(taskId)! };
    }

    // 2) Otherwise it's more work for an agent.
    const { agent: mentioned, prompt } = parseMention(text);
    const agent = mentioned ?? task.activeAgent ?? this.repo(task.repoId).defaultAgent;
    const kind = mentioned && mentioned !== task.activeAgent ? "handoff" : "followup";
    this.deps.log.write(taskId, { type: "prompt", author: "me", text });
    this.enqueue({ taskId, agent, prompt: prompt || text, kind });
    return { message, task: this.store.getTask(taskId)! };
  }

  /** POST /tasks/:id/stop. Also cancels a queued run. */
  async stop(taskId: string): Promise<Task> {
    const task = this.task(taskId);
    this.taskQueues.delete(taskId);
    const queuedIndex = this.globalQueue.findIndex((r) => r.taskId === taskId);
    if (queuedIndex >= 0) this.globalQueue.splice(queuedIndex, 1);

    const run = this.active.get(taskId);
    if (run) {
      // Unblock an agent waiting on questions, then abort it. execute()
      // notices the abort (even mid commit/push/PR) and marks the task "stopped".
      this.releaseQuestions(taskId, "Stopped by the user.");
      run.controller.abort();
    } else if (task.status === "queued") {
      this.markStopped(taskId);
    }
    this.refreshQueuePositions();
    return this.store.getTask(taskId)!;
  }

  /** "Stop all" in settings. */
  async stopAll(): Promise<number> {
    const ids = new Set([...this.active.keys(), ...this.globalQueue.map((r) => r.taskId)]);
    for (const id of ids) await this.stop(id);
    return ids.size;
  }

  /**
   * POST /tasks/:id/merge: re-check mergeable, squash-merge, clean up (PRD 4.7).
   * A second request for the same task while the first is still talking to
   * GitHub gets the first one's result instead of merging again.
   */
  async merge(taskId: string): Promise<Task> {
    const inFlight = this.merging.get(taskId);
    if (inFlight) return inFlight;
    const attempt = this.mergeOnce(taskId).finally(() => this.merging.delete(taskId));
    this.merging.set(taskId, attempt);
    return attempt;
  }

  private async mergeOnce(taskId: string): Promise<Task> {
    const task = this.task(taskId);
    // Already done (e.g. a late duplicate tap): nothing to merge, no new message.
    if (task.status === "merged") return task;
    const repo = this.repo(task.repoId);
    if (this.active.has(taskId)) throw new TaskError(409, "An agent is still working on this task.");
    if (!task.prNumber) {
      throw new TaskError(400, this.deps.github ? "This task has no PR yet." : "No PR: set GITHUB_TOKEN in server/.env to enable PRs.");
    }
    const { github, ref } = this.githubFor(repo);

    const pr = await github.getPr(ref, task.prNumber);
    if (pr.merged) return this.completeMerged(task, "Already merged on GitHub.");
    if (pr.state === "closed") throw new TaskError(409, "The PR was closed on GitHub.");
    // Only "Ready for review" can merge. A stopped, failed or conflicted task
    // may have local work that never reached the PR, so what I reviewed in
    // the app isn't what GitHub would merge.
    if (task.status !== "in_review") {
      throw new TaskError(409, `Only a task that's ready for review can be merged (this one is ${task.status.replace(/_/g, " ")}).`);
    }
    if (pr.mergeable === "conflicting") {
      await this.flagConflicted(task, "Can't merge yet");
      throw new TaskError(409, "The PR conflicts with main. Tap Fix conflicts.");
    }
    // The app's diff comes from the local worktree; the merge takes GitHub's
    // branch. They must be the same commit, or I'd merge code I never saw.
    if (task.worktreePath && existsSync(task.worktreePath)) {
      const local = await gitOps.headSha(task.worktreePath);
      if (local !== pr.headSha) {
        throw new TaskError(409, "The PR on GitHub doesn't match the changes you reviewed. Tap Keep going to republish, or check the PR on GitHub.");
      }
    }

    try {
      // Passing the head commit makes GitHub refuse if the branch moves now.
      await github.mergePr(ref, task.prNumber, task.title, pr.headSha);
    } catch (err) {
      throw new TaskError(502, `GitHub refused the merge: ${(err as Error).message}`);
    }
    await github.deleteBranch(ref, task.branch ?? "");
    return this.completeMerged(task, `Merged PR #${task.prNumber} into ${repo.defaultBranch}.`);
  }

  /** POST /tasks/:id/reject: close the PR, delete the branch + worktree (PRD 4.7). */
  async reject(taskId: string): Promise<Task> {
    const before = this.task(taskId);
    const repo = this.repo(before.repoId);
    const run = this.active.get(taskId);
    if (run || before.status === "queued") await this.stop(taskId);
    // Wait for a running publish to wind down. Otherwise it could open a PR
    // or push a branch *after* we closed/deleted them here.
    if (run) await run.done;
    // Re-read: the run may have opened the PR while we waited.
    const task = this.task(taskId);

    if (task.prNumber && this.deps.github) {
      const { github, ref } = this.githubFor(repo);
      try {
        await github.closePr(ref, task.prNumber);
      } catch (err) {
        // Closing failed (GitHub down, no permission). Fine only if the PR is
        // already closed. Otherwise stop HERE: deleting the worktree and
        // marking the task rejected would leave an open PR on GitHub that
        // nothing watches any more.
        const pr = await github.getPr(ref, task.prNumber).catch(() => null);
        if (pr?.state !== "closed") {
          throw new TaskError(502, `Couldn't close PR #${task.prNumber} on GitHub (${(err as Error).message}). Nothing was deleted; try Reject again.`);
        }
      }
      await github.deleteBranch(ref, task.branch ?? "");
    }
    await gitOps.removeWorktree(repo.path, task.worktreePath, task.branch);
    // worktreePath: null = "nothing on disk any more", so GET /diff answers
    // "cleaned up" instead of crashing on a folder that's gone.
    this.setTask(taskId, { status: "rejected", queuePosition: null, worktreePath: null });
    this.post({ repoId: task.repoId, taskId, author: "system", kind: "system", text: "Rejected. PR closed, branch and worktree deleted." });
    return this.store.getTask(taskId)!;
  }

  /** POST /tasks/:id/fix-conflicts: hand the conflict back to the same agent (PRD 4.10). */
  async fixConflicts(taskId: string): Promise<Task> {
    const task = this.task(taskId);
    if (task.status !== "conflicted") throw new TaskError(409, "This task has no conflicts to fix.");
    const agent = task.activeAgent ?? this.repo(task.repoId).defaultAgent;
    this.post({ repoId: task.repoId, taskId, author: "me", kind: "text", text: "Fix conflicts" });
    this.enqueue({ taskId, agent, prompt: "", kind: "fix" });
    return this.store.getTask(taskId)!;
  }

  /** Called on startup: runs can't survive a restart, so mark them stopped. */
  recoverAfterRestart(): void {
    for (const task of this.store.listTasks({ statuses: ["running", "queued", "waiting_on_user"] })) {
      this.markStopped(task.id, "The server restarted, so this run stopped. Send a message to continue where it left off.");
    }
  }

  // =====================================================================
  // Queues
  // =====================================================================

  private enqueue(req: RunRequest): void {
    // Busy task (one agent per worktree): wait in the task's own line.
    if (this.active.has(req.taskId) || this.globalQueue.some((r) => r.taskId === req.taskId)) {
      const line = this.taskQueues.get(req.taskId) ?? [];
      line.push(req);
      this.taskQueues.set(req.taskId, line);
      const busyAgent = this.active.get(req.taskId)?.agent ?? this.store.getTask(req.taskId)?.activeAgent ?? "another agent";
      this.post({
        repoId: this.task(req.taskId).repoId,
        taskId: req.taskId,
        author: "system",
        kind: "system",
        text: `Queued behind ${displayName(busyAgent)}`,
        meta: { queuedAgent: req.agent },
      });
      return;
    }
    this.globalQueue.push(req);
    this.setTask(req.taskId, { status: "queued", activeAgent: req.agent });
    this.pump();
  }

  /** Starts queued runs while there's capacity. */
  private pump(): void {
    while (this.active.size < this.deps.config.maxConcurrentRuns && this.globalQueue.length > 0) {
      const req = this.globalQueue.shift()!;
      const run: ActiveRun = { agent: req.agent, controller: new AbortController(), done: Promise.resolve(), timedOut: false };
      this.active.set(req.taskId, run);
      // Not awaited on purpose: runs happen in the background while pump
      // keeps starting others. execute() catches its own errors. `done` is
      // kept so Reject can wait for this exact run to finish.
      run.done = this.execute(req, run).finally(() => this.afterRun(req.taskId));
    }
    this.refreshQueuePositions();
  }

  private afterRun(taskId: string): void {
    this.active.delete(taskId);
    this.pendingAnswers.delete(taskId);
    // Next request waiting on this same task, if any.
    const line = this.taskQueues.get(taskId);
    const next = line?.shift();
    if (line && line.length === 0) this.taskQueues.delete(taskId);
    if (next && OPEN_STATUSES.includes(this.task(taskId).status)) this.globalQueue.unshift(next);
    this.pump();
  }

  /** Keeps queue_position in sync so the app can show "3rd in line". */
  private refreshQueuePositions(): void {
    this.globalQueue.forEach((req, index) => {
      if (this.store.getTask(req.taskId)?.queuePosition !== index + 1) this.setTask(req.taskId, { queuePosition: index + 1 });
    });
  }

  // =====================================================================
  // Running an agent
  // =====================================================================

  private async execute(req: RunRequest, run: ActiveRun): Promise<void> {
    const { controller } = run;
    const adapter = this.deps.agents[req.agent];
    let task = this.task(req.taskId);
    const repo = this.repo(task.repoId);
    const watchdog = this.startWatchdog(task.id, run);

    try {
      task = this.setTask(task.id, { status: "running", activeAgent: req.agent, queuePosition: null, startedAt: Date.now(), error: null });
      this.deps.log.write(task.id, { type: "status", status: `${adapter.displayName} is working` });
      task = await this.ensureWorktree(task, repo, req.agent);
      this.deps.demo?.openForTask(task, repo);

      // Fix conflicts: the server starts the rebase; the agent resolves it.
      let prompt = req.prompt;
      if (req.kind === "fix") {
        const fixPrompt = await this.prepareFix(task, repo);
        if (fixPrompt === null) {
          // Rebased cleanly on its own (main moved again); no agent needed.
          await this.finishRun(task.id, repo, req.agent, task.summary ?? "Rebased onto the latest main.", controller.signal);
          return;
        }
        prompt = fixPrompt;
      } else if (req.kind === "handoff" || (req.kind === "followup" && !this.store.getSessionId(task.id, req.agent))) {
        prompt = await this.handoffContext(task, repo, req.agent) + "\n\nYour task now:\n" + req.prompt;
      }
      prompt += "\n\n" + RESULT_FORMAT_INSTRUCTIONS + (req.kind === "fix" ? "\n(Exception for this task: `git add` and `git rebase --continue` are expected.)" : "");

      let finalSummary: string | null = null;
      let sessionId = this.store.getSessionId(task.id, req.agent) ?? undefined;
      // Usually runs once. A second pass only happens when the saved session
      // can't be resumed (see below).
      for (let attempt = 0; attempt < 2 && finalSummary === null; attempt++) {
        const events = adapter.run({
          cwd: task.worktreePath!,
          prompt,
          sessionId,
          testCommand: repo.testCommand,
          signal: controller.signal,
          askUser: (q) => this.askUser(task.id, req.agent, q),
        });

        let retryFresh = false;
        for await (const event of events) {
          if (controller.signal.aborted) break;
          if (event.type === "session") {
            this.store.saveSession(task.id, req.agent, event.sessionId);
          } else if (event.type === "progress") {
            this.recordProgress(task, req.agent, event.text, event.detail, event.meaningful ?? false);
          } else if (event.type === "done") {
            if (event.sessionId) this.store.saveSession(task.id, req.agent, event.sessionId);
            finalSummary = event.summary;
          } else if (event.type === "error") {
            // The saved session is gone (the agent's config folder changed,
            // or its old transcripts were cleaned up). Resuming it fails
            // every time, which left the task stuck for good. Instead, start
            // a fresh session once, handing it the task's history + diff.
            if (sessionId && attempt === 0 && /No conversation found with session ID/i.test(event.message)) {
              retryFresh = true;
              break;
            }
            throw new Error(event.message);
          }
        }
        if (!retryFresh || controller.signal.aborted) break;
        sessionId = undefined;
        prompt = (await this.handoffContext(task, repo, req.agent)) + "\n\nYour task now:\n" + prompt;
        this.deps.log.write(task.id, { type: "status", status: `${adapter.displayName}'s earlier session wasn't found; starting a fresh one with the task's history` });
      }

      if (controller.signal.aborted) {
        this.endAbortedRun(task.id, req.agent, run);
        return;
      }
      // Only a run that explicitly reported "done" gets committed/pushed/PR'd.
      // If the stream just ended (crash, killed process), that's an error:
      // never ship whatever happens to be sitting in the worktree.
      if (finalSummary === null) throw new Error(`${adapter.displayName} stopped without reporting a result.`);
      await this.finishRun(task.id, repo, req.agent, finalSummary, controller.signal);
    } catch (err) {
      if (controller.signal.aborted) {
        this.endAbortedRun(task.id, req.agent, run);
        return;
      }
      this.failTask(task.id, req.agent, (err as Error).message);
    } finally {
      clearInterval(watchdog);
    }
  }

  /** A run that was aborted: "stopped" if I tapped Stop, an error if it ran too long. */
  private endAbortedRun(taskId: string, agent: AgentName, run: ActiveRun): void {
    if (!run.timedOut) return this.markStopped(taskId);
    const minutes = Math.round(this.deps.config.runTimeoutMs / 60_000);
    this.failTask(taskId, agent, `Stopped after ${minutes} minute(s) of work (RUN_TIMEOUT_MINUTES). Send a message to continue where it left off.`);
  }

  /**
   * Stops a run that has been *working* longer than RUN_TIMEOUT_MINUTES, so
   * a looping agent can't burn usage (and hold a run slot) forever. Time
   * spent waiting for my answer doesn't count: a question can sit overnight.
   */
  private startWatchdog(taskId: string, run: ActiveRun): NodeJS.Timeout {
    const limit = this.deps.config.runTimeoutMs;
    let worked = 0;
    let last = Date.now();
    const timer = setInterval(
      () => {
        const now = Date.now();
        if (!this.pendingAnswers.get(taskId)?.length) worked += now - last;
        last = now;
        if (worked >= limit && !run.controller.signal.aborted) {
          run.timedOut = true;
          this.releaseQuestions(taskId, "Stopped: the run took too long.");
          run.controller.abort();
        }
      },
      // Check often enough to be roughly on time, without busy-looping.
      Math.min(5_000, Math.max(10, limit / 4)),
    );
    timer.unref(); // never keeps the process alive on shutdown
    return timer;
  }

  /** Answers every open question for a task (used by Stop and the watchdog). */
  private releaseQuestions(taskId: string, reply: string): void {
    const waiting = this.pendingAnswers.get(taskId) ?? [];
    this.pendingAnswers.delete(taskId);
    for (const answer of waiting) answer(reply);
  }

  /** Creates the task's worktree + branch the first time it runs. */
  private async ensureWorktree(task: Task, repo: RepoConfig, agent: AgentName): Promise<Task> {
    if (task.worktreePath) return task;
    const branch = gitOps.branchName(agent, task.id);
    const { worktreePath, baseSha } = await gitOps.createWorktree({
      repoPath: repo.path,
      defaultBranch: repo.defaultBranch,
      worktreesDir: this.deps.config.worktreesDir,
      repoId: repo.id,
      taskId: task.id,
      branch,
    });
    return this.setTask(task.id, { branch, worktreePath, baseSha });
  }

  /**
   * The agent asked something or wants a permission. Post it as a "Needs
   * you" bubble, notify me, and wait. The promise resolves when my reply
   * arrives in handleTaskMessage().
   */
  private askUser(taskId: string, agent: AgentName, question: AgentQuestion): Promise<string> {
    const task = this.task(taskId);
    this.post({
      repoId: task.repoId,
      taskId,
      author: agent,
      kind: "question",
      text: question.text,
      meta: question.options?.length ? { options: question.options } : null,
    });
    this.setTask(taskId, { status: "waiting_on_user" });
    this.deps.log.write(taskId, { type: "question", agent, text: question.text });
    void this.deps.notifier.send({ kind: "needs_you", taskId, title: `${displayName(agent)} needs you · ${this.repo(task.repoId).displayName}`, body: question.text });
    return new Promise((resolve) => {
      const waiting = this.pendingAnswers.get(taskId) ?? [];
      waiting.push(resolve);
      this.pendingAnswers.set(taskId, waiting);
    });
  }

  /**
   * Every progress event goes to the log + WebSocket (cheap, live). Only some
   * become stored "progress" messages (the Activity log): meaningful steps
   * (edits, commands) always, chatter at most every PROGRESS_THROTTLE_SECONDS.
   */
  private recordProgress(task: Task, agent: AgentName, text: string, detail: string | undefined, meaningful: boolean): void {
    if (!text) return;
    this.deps.log.write(task.id, { type: "progress", agent, text, detail });
    bus.publish({ type: "task.progress", data: { taskId: task.id, repoId: task.repoId, agent, text, at: Date.now() } });

    // An edit just happened: refresh this task's changed files and warn about
    // overlap with other tasks now (PRD 4.9: "after each agent turn"), not
    // only when the run ends. Throttled: git diff on every edit is wasteful.
    if (meaningful && text.startsWith("Editing")) this.scheduleOverlapCheck(task.id);

    const last = this.lastProgressSaved.get(task.id) ?? 0;
    if (meaningful || Date.now() - last >= this.deps.config.progressThrottleSeconds * 1000) {
      this.lastProgressSaved.set(task.id, Date.now());
      this.post({ repoId: task.repoId, taskId: task.id, author: agent, kind: "progress", text });
    }
  }

  // =====================================================================
  // After the agent finishes: commit → rebase → push → PR (PRD 4.7)
  // =====================================================================

  private async finishRun(taskId: string, repo: RepoConfig, agent: AgentName, resultText: string, signal: AbortSignal): Promise<void> {
    // Stop/Reject can arrive while we're committing or talking to GitHub.
    // Check before every step that changes something outside this process,
    // so a stopped task never pushes or opens a PR afterwards.
    const checkpoint = () => {
      if (signal.aborted) throw new RunAborted();
    };
    checkpoint();
    let task = this.task(taskId);
    const cwd = task.worktreePath!;
    const parsed = parseResult(resultText);
    const title = task.prNumber || task.summary ? task.title : parsed.title ?? task.title;

    // 1) A Fix-conflicts run may leave the rebase mid-way (e.g. the agent
    //    resolved files but its sandbox couldn't run `git rebase --continue`).
    const stillConflicted = await this.completeRebaseIfPossible(cwd, repo.defaultBranch);
    if (stillConflicted) {
      await this.flagConflicted(task, "The agent couldn't finish resolving", stillConflicted);
      return;
    }

    // 1b) Never commit or publish leftover conflict markers (<<<<<<< / >>>>>>>).
    const markers = await gitOps.conflictMarkerFiles(cwd, repo.defaultBranch);
    if (markers.length > 0) {
      await this.flagConflicted(task, "Conflict markers are still in", markers);
      return;
    }
    checkpoint();

    // 2) Commit whatever the agent left uncommitted, using its PR title.
    //    Secret-looking new files (.env, keys) are held back; say so.
    await this.commitAndReport(task, title);

    // 3) What changed in total, compared with main.
    const diff = await gitOps.structuredDiff(cwd, repo.defaultBranch);
    task = this.setTask(taskId, {
      title,
      summary: parsed.summary,
      testsStatus: parsed.tests,
      stats: diff.stats,
      changedFiles: diff.files.map((f) => f.path),
    });

    if (diff.files.length === 0) {
      // Nothing to review (e.g. a question about the code). Show the whole
      // answer, like a chat reply, not just the SUMMARY line: for "summarize
      // this project" the answer *is* the point.
      const answer = answerText(resultText) || parsed.summary || "Done. No files changed.";
      this.setTask(taskId, { status: "done" });
      this.postResult(task, agent, answer, { noChanges: true });
      void this.deps.notifier.send({ kind: "done", taskId, title: `${displayName(agent)} · ${repo.displayName}`, body: answer.slice(0, 200) });
      return;
    }

    // 4) Rebase onto the latest main before the PR opens. Conflicts don't
    //    stop the PR from opening; GitHub just shows it as conflicting.
    checkpoint();
    const rebase = await gitOps.rebaseOntoDefault(cwd, repo.defaultBranch, { leaveConflicts: false });
    if (rebase.ok) task = this.setTask(taskId, { baseSha: rebase.baseSha });

    // 5) Push + open (or update) the PR. Pushing and the GitHub call take a
    //    few seconds; say so live, so the chat shows "Opening a pull
    //    request…" under the typing dots instead of looking stuck with no
    //    Merge button. The result card (View Diff | Merge) follows right after.
    checkpoint();
    if (this.deps.github) this.recordProgress(task, agent, task.prNumber ? "Updating the pull request…" : "Opening a pull request…", undefined, false);
    task = await this.publishPr(task, repo, parsed.summary, diff.files.map((f) => f.path), parsed.tests, checkpoint);
    checkpoint();

    if (!rebase.ok) {
      this.postResult(task, agent, parsed.summary, {});
      await this.flagConflicted(task, "Conflicts with main", rebase.conflicts);
      void this.checkOverlaps(this.task(taskId));
      return;
    }

    this.setTask(taskId, { status: "in_review", conflictFiles: [] });
    task = this.task(taskId);
    this.postResult(task, agent, parsed.summary, {});
    void this.deps.notifier.send({
      kind: "done",
      taskId,
      title: `${displayName(agent)} · ${repo.displayName}`,
      body: `Ready for review · ${diff.stats.filesChanged} files${task.prNumber ? ` · PR #${task.prNumber}` : ""}\n${parsed.summary.slice(0, 160)}`,
    });
    void this.checkOverlaps(task);
  }

  /** Pushes the branch and opens/updates the PR. No-op without GitHub. */
  private async publishPr(task: Task, repo: RepoConfig, summary: string, files: string[], tests: string | null, checkpoint: () => void): Promise<Task> {
    const ref = parseGitHubRemote(repo.remote);
    if (!this.deps.github || !ref || !task.branch) return task;
    if (!(await gitOps.hasRemote(task.worktreePath!))) return task;

    await gitOps.pushBranch(task.worktreePath!, task.branch);
    checkpoint(); // stopped during the push: don't open a PR
    const body = [
      summary,
      "",
      "**Files changed**",
      ...files.map((f) => `- \`${f}\``),
      "",
      `**Tests:** ${tests ?? "unknown"}`,
      "",
      `_Task \`${task.id}\` · ${displayName(task.activeAgent ?? "agent")} via AgentChat_`,
    ].join("\n");
    const pr = await this.deps.github.openPr(ref, { branch: task.branch, base: repo.defaultBranch, title: task.title, body });
    return this.setTask(task.id, { prNumber: pr.number, prUrl: pr.url });
  }

  /** The result bubble: summary + stats + PR link + action buttons (PRD 4.2 step 6). */
  private postResult(task: Task, agent: AgentName, summary: string, extra: Record<string, unknown>): void {
    const stats = task.stats;
    this.post({
      repoId: task.repoId,
      taskId: task.id,
      author: agent,
      kind: "result",
      text: summary,
      meta: {
        ...extra,
        title: task.title,
        testsStatus: task.testsStatus,
        filesChanged: stats?.filesChanged ?? 0,
        additions: stats?.additions ?? 0,
        deletions: stats?.deletions ?? 0,
        prNumber: task.prNumber,
        prUrl: task.prUrl,
      },
    });
    this.deps.log.write(task.id, {
      type: "result",
      agent,
      text: summary,
      stats: stats ? `${stats.filesChanged} files +${stats.additions} −${stats.deletions}` : undefined,
      prUrl: task.prUrl,
    });
    this.deps.demo?.taskFinished(task.id);
  }

  // =====================================================================
  // Conflicts (PRD 4.10)
  // =====================================================================

  /**
   * Starts the rebase for a Fix-conflicts run. Returns the agent's prompt,
   * or null if the rebase went through cleanly with no help needed.
   */
  private async prepareFix(task: Task, repo: RepoConfig): Promise<string | null> {
    const cwd = task.worktreePath!;
    const tests = repo.testCommand ? `Rerun the tests with \`${repo.testCommand}\`.` : `Rerun the tests.`;

    // a) An earlier fix attempt left the rebase paused. NEVER commit in this
    //    state: `git add -A` would stage the conflict markers and the
    //    server would ship them. Pick the rebase up where it stopped.
    if (gitOps.isRebaseInProgress(cwd, await gitOps.gitDirOf(cwd))) {
      const files = await this.completeRebaseIfPossible(cwd, repo.defaultBranch);
      if (files === null) return null; // finished on its own
      return [
        `A rebase of this branch onto the latest ${repo.defaultBranch} is in progress in this directory and is still unresolved in: ${describeFiles(files)}.`,
        `Resolve the conflicts in those files (remove every <<<<<<< / ======= / >>>>>>> marker), keeping both intents where possible.`,
        `Then \`git add\` the resolved files and run \`git rebase --continue\` (repeat if more conflicts come up) until the rebase finishes.`,
        tests,
        `Explain what you changed.`,
      ].join(" ");
    }

    // b) Markers left in the files (committed or not) by an earlier attempt:
    //    fix those first; finishRun rebases afterwards.
    const markers = await gitOps.conflictMarkerFiles(cwd, repo.defaultBranch);
    if (markers.length > 0) {
      return [
        `These files still contain merge-conflict markers (<<<<<<< / ======= / >>>>>>>): ${describeFiles(markers)}.`,
        `Resolve each conflict by editing the file, keeping both intents where possible, and remove every marker.`,
        tests,
        `Explain what you changed.`,
      ].join(" ");
    }

    // c) The normal case: commit, start the rebase, stop on conflicts.
    await this.commitAndReport(task, task.title);
    const rebase = await gitOps.rebaseOntoDefault(cwd, repo.defaultBranch, { leaveConflicts: true });
    if (rebase.ok) return null;
    return [
      `A rebase of this branch onto the latest ${repo.defaultBranch} is in progress in this directory and stopped on conflicts in: ${describeFiles(rebase.conflicts)}.`,
      `Resolve the conflicts in those files, keeping both intents where possible.`,
      `Then \`git add\` the resolved files and run \`git rebase --continue\` (repeat if more conflicts come up) until the rebase finishes.`,
      tests,
      `Explain what you changed.`,
    ].join(" ");
  }

  /**
   * If a rebase is paused: continue it when no files are still conflicted.
   * Returns the conflicted files if it can't, or null when the tree is clean.
   */
  private async completeRebaseIfPossible(cwd: string, defaultBranch: string): Promise<string[] | null> {
    const gitDir = await gitOps.gitDirOf(cwd);
    for (let step = 0; step < 50 && gitOps.isRebaseInProgress(cwd, gitDir); step++) {
      const conflicts = await gitOps.conflictedFiles(cwd);
      if (conflicts.length > 0) return conflicts;
      // "Resolved" in git's eyes (git add'ed) but markers still in the file:
      // continuing would commit them, so stop here and report those files.
      const markers = await gitOps.conflictMarkerFiles(cwd, defaultBranch);
      if (markers.length > 0) return markers;
      await gitOps.git(cwd, ["add", "-A"]);
      try {
        await gitOps.git(cwd, ["rebase", "--continue"]);
      } catch {
        // Either another conflicting commit (loop checks again) or an empty
        // commit after resolution, which we skip.
        if ((await gitOps.conflictedFiles(cwd)).length === 0) await gitOps.git(cwd, ["rebase", "--skip"]).catch(() => undefined);
      }
    }
    return null;
  }

  /**
   * Marks a task conflicted and tells me, naming the cause (PRD 4.10: e.g.
   * "Conflicts with main after 'Fix takeoff bug' (Claude) merged · flight.py").
   */
  async flagConflicted(task: Task, headline: string, files?: string[]): Promise<void> {
    const repo = this.repo(task.repoId);
    const conflictFiles = files ?? (task.worktreePath ? await gitOps.predictConflicts(task.worktreePath, repo.defaultBranch).catch(() => []) : []);
    const cause = this.likelyConflictCause(task, conflictFiles);
    const causeText = cause ? ` after '${cause.title}' (${displayName(cause.activeAgent ?? "agent")}) merged` : "";
    const text = `${headline === "Conflicts with main" ? "Conflicts with main" : headline}${causeText}${conflictFiles.length ? " · " + conflictFiles.join(", ") : ""}`;

    this.setTask(task.id, { status: "conflicted", conflictFiles });
    this.post({
      repoId: task.repoId,
      taskId: task.id,
      author: "system",
      kind: "system",
      text,
      meta: { conflict: true, files: conflictFiles, causeTaskId: cause?.id ?? null },
    });
    this.deps.log.write(task.id, { type: "system", text });
    void this.deps.notifier.send({ kind: "conflict", taskId: task.id, title: `Conflict · ${repo.displayName}`, body: `${task.title}: ${text}` });
  }

  /**
   * The merged task that most likely caused this conflict: one that merged
   * after this task's latest run started *and* touched a conflicting file.
   * If nothing fits, no cause is named, rather than blaming whichever task
   * happened to merge last.
   */
  private likelyConflictCause(task: Task, conflictFiles: string[]): Task | null {
    const since = task.startedAt ?? task.createdAt;
    const files = new Set(conflictFiles);
    return (
      this.store
        .listTasks({ repoId: task.repoId, statuses: ["merged"] }) // newest first
        .find((t) => t.id !== task.id && t.updatedAt > since && t.changedFiles.some((f) => files.has(f))) ?? null
    );
  }

  /**
   * The PR watcher saw GitHub say "mergeable" again for a conflicted task
   * (e.g. the change that conflicted was reverted on main). Only go back to
   * review if the local worktree agrees: no rebase paused, nothing
   * uncommitted (e.g. leftover conflict markers), and the same commit as the PR.
   */
  async clearConflictIfResolved(task: Task, prHeadSha: string): Promise<boolean> {
    if (task.status !== "conflicted" || this.active.has(task.id) || !task.worktreePath || !existsSync(task.worktreePath)) return false;
    const cwd = task.worktreePath;
    if (gitOps.isRebaseInProgress(cwd, await gitOps.gitDirOf(cwd))) return false;
    if (await gitOps.hasUncommittedChanges(cwd)) return false;
    if ((await gitOps.headSha(cwd)) !== prHeadSha) return false;
    this.setTask(task.id, { status: "in_review", conflictFiles: [] });
    this.post({ repoId: task.repoId, taskId: task.id, author: "system", kind: "system", text: "No longer conflicts with main · ready for review" });
    return true;
  }


  /** Marks merged + cleans up. Used by Merge and by the PR watcher. */
  async completeMerged(task: Task, note: string): Promise<Task> {
    // Only the first caller finishes the merge. The Merge tap, a second tap,
    // and the PR watcher can all notice "merged" around the same moment;
    // without this, the chat got "Already merged" *and* "Merged PR #6".
    const current = this.task(task.id);
    if (current.status === "merged") return current;
    const repo = this.repo(task.repoId);
    await gitOps.removeWorktree(repo.path, task.worktreePath, task.branch);
    this.setTask(task.id, { status: "merged", queuePosition: null, worktreePath: null });
    this.post({ repoId: task.repoId, taskId: task.id, author: "system", kind: "system", text: note });
    // Update the main checkout's remote-tracking ref so new tasks start from
    // the merged code. fetch only; the main checkout's files are untouched.
    await gitOps.fetchDefault(repo.path, repo.defaultBranch);
    return this.store.getTask(task.id)!;
  }

  /** Marks rejected + cleans up when the PR was closed on GitHub. */
  async completeClosedOnGitHub(task: Task): Promise<void> {
    const repo = this.repo(task.repoId);
    await gitOps.removeWorktree(repo.path, task.worktreePath, task.branch);
    this.setTask(task.id, { status: "rejected", worktreePath: null });
    this.post({ repoId: task.repoId, taskId: task.id, author: "system", kind: "system", text: "The PR was closed on GitHub." });
  }

  // =====================================================================
  // Overlap warnings (PRD 4.9)
  // =====================================================================

  /** At most every 20s per task: recompute changed files, then check overlaps. */
  private scheduleOverlapCheck(taskId: string): void {
    const last = this.lastOverlapCheck.get(taskId) ?? 0;
    if (Date.now() - last < 20_000) return;
    this.lastOverlapCheck.set(taskId, Date.now());
    void (async () => {
      const task = this.store.getTask(taskId);
      if (!task?.worktreePath) return;
      const repo = this.repo(task.repoId);
      const files = await gitOps.changedFiles(task.worktreePath, repo.defaultBranch);
      await this.checkOverlaps(this.setTask(taskId, { changedFiles: files }));
    })().catch((err) => console.warn(`[overlap] ${taskId}: ${(err as Error).message}`));
  }

  private async checkOverlaps(task: Task): Promise<void> {
    if (task.changedFiles.length === 0) return;
    const mine = new Set(task.changedFiles);
    const others = this.store
      .listTasks({ repoId: task.repoId, statuses: ["queued", "running", "waiting_on_user", "in_review", "conflicted"] })
      .filter((t) => t.id !== task.id);

    for (const other of others) {
      const shared = other.changedFiles.filter((f) => mine.has(f));
      if (shared.length === 0) continue;
      const key = [task.id, other.id].sort().join("|") + "|" + shared.sort().join(",");
      if (this.warnedOverlaps.has(key)) continue; // warn once per pair + file set
      this.warnedOverlaps.add(key);

      const files = shared.join(", ");
      const warn = (target: Task, about: Task) =>
        this.post({
          repoId: target.repoId,
          taskId: target.id,
          author: "system",
          kind: "system",
          text: `Heads up: ${displayName(about.activeAgent ?? "another agent")} is also editing ${files} in '${about.title}'.`,
          meta: { overlap: { taskId: about.id, files: shared } },
        });
      warn(task, other);
      warn(other, task);
    }
  }

  // =====================================================================
  // Handoff context (PRD 4.4)
  // =====================================================================

  /**
   * What a new agent needs to pick up a task: the conversation so far and
   * the current diff. Trimmed so a long task doesn't blow up the prompt.
   */
  private async handoffContext(task: Task, repo: RepoConfig, agent: AgentName): Promise<string> {
    const history = this.store
      .listTaskMessages(task.id)
      .filter((m) => m.kind !== "progress")
      .slice(-30)
      .map((m) => `${m.author === "me" ? "User" : displayName(m.author)}: ${m.text.slice(0, 800)}`)
      .join("\n");
    const diff = task.worktreePath ? await gitOps.rawDiff(task.worktreePath, repo.defaultBranch, 20_000).catch(() => "") : "";
    return [
      `You are ${displayName(agent)}, joining a coding task that other agents may have worked on. This directory is the task's own git worktree.`,
      `Task: ${task.title}`,
      "",
      "Conversation so far:",
      history || "(none)",
      "",
      "Current changes compared with main:",
      diff ? "```diff\n" + diff + "\n```" : "(no changes yet)",
    ].join("\n");
  }

  // =====================================================================
  // Small helpers
  // =====================================================================

  /** Commits the worktree and posts a notice if secret-looking files were held back. */
  private async commitAndReport(task: Task, message: string): Promise<void> {
    const { skipped } = await gitOps.commitAll(task.worktreePath!, message);
    if (skipped.length === 0) return;
    const text = `Not committed (looks like a secret): ${skipped.join(", ")}. The file stays in the worktree; add it to .gitignore or commit it yourself if it's meant to be shared.`;
    this.post({ repoId: task.repoId, taskId: task.id, author: "system", kind: "system", text, meta: { skippedFiles: skipped } });
    this.deps.log.write(task.id, { type: "system", text });
  }

  private markStopped(taskId: string, text = "Stopped."): void {
    const task = this.store.getTask(taskId);
    // Reject stops a run and then finishes first; don't overwrite "rejected".
    if (!task || task.status === "rejected" || task.status === "merged") return;
    this.setTask(taskId, { status: "stopped", queuePosition: null });
    this.post({ repoId: task.repoId, taskId, author: "system", kind: "system", text });
    this.deps.log.write(taskId, { type: "status", status: "stopped" });
  }

  private failTask(taskId: string, agent: AgentName, message: string): void {
    const task = this.task(taskId);
    console.error(`[task ${taskId}] ${message}`);
    this.setTask(taskId, { status: "error", error: message, queuePosition: null });
    this.post({ repoId: task.repoId, taskId, author: agent, kind: "error", text: message });
    this.deps.log.write(taskId, { type: "error", text: message });
    this.deps.demo?.taskFinished(taskId);
    void this.deps.notifier.send({ kind: "error", taskId, title: `${displayName(agent)} hit an error · ${this.repo(task.repoId).displayName}`, body: message.slice(0, 200) });
  }

  /** Saves a message and pushes it to the app. */
  private post(input: Parameters<Store["addMessage"]>[0]): Message {
    const message = this.store.addMessage(input);
    bus.publish({ type: "message.created", data: message });
    return message;
  }

  /** Updates a task and pushes the new state to the app. */
  private setTask(taskId: string, changes: Parameters<Store["updateTask"]>[1]): Task {
    const task = this.store.updateTask(taskId, changes);
    this.publishTask(task);
    return task;
  }

  private publishTask(task: Task): void {
    bus.publish({ type: "task.updated", data: task });
  }

  private task(id: string): Task {
    const task = this.store.getTask(id);
    if (!task) throw new TaskError(404, `No task ${id}`);
    return task;
  }

  repo(id: string): RepoConfig {
    const repo = this.deps.repos.get(id);
    if (!repo) throw new TaskError(404, `No repo "${id}" (it may have been removed)`);
    return repo;
  }

  private githubFor(repo: RepoConfig) {
    const ref = parseGitHubRemote(repo.remote);
    if (!this.deps.github || !ref) throw new TaskError(400, "This repo has no GitHub remote or GITHUB_TOKEN isn't set.");
    return { github: this.deps.github, ref };
  }

  isActive(taskId: string): boolean {
    return this.active.has(taskId);
  }
}

/** "flight.py, nav.py" for a prompt; a hint instead of an empty list. */
function describeFiles(files: string[]): string {
  return files.length > 0 ? files.join(", ") : "(git didn't list the files; run `git status` to see them)";
}

/** "Claude" for "claude", etc. */
export function displayName(agent: string): string {
  return agent.charAt(0).toUpperCase() + agent.slice(1);
}

/** A task title from the first prompt: first line, trimmed to ~60 chars. */
export function titleFrom(prompt: string): string {
  const line = prompt.split("\n")[0]!.trim();
  const capped = line.length > 60 ? line.slice(0, 57).trimEnd() + "…" : line;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

// Re-exported so routes can import the status type from one place.
export type { TaskStatus };
