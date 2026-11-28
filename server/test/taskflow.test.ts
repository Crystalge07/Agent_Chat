// taskflow.test.ts: the task lifecycle with a fake GitHub, plus regressions
// from the review: merging what wasn't reviewed, Reject racing a publish,
// two questions at once, runaway runs, and Fix conflicts shipping markers.
//
// "GitHub" here is a fake PullRequestApi; the git side is real: each repo
// gets a bare repo as its `origin`, so pushes really happen.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { AgentEvent, RunOptions } from "../src/agents/types.js";
import type { Config } from "../src/config.js";
import { bus } from "../src/events.js";
import type { PrState, PullRequestApi, RepoRef } from "../src/github.js";
import { PrWatcher } from "../src/tasks/prWatcher.js";
import { AUTH, eventually, makeGitRepo, makeHarness } from "./harness.js";

const DONE = "TITLE: Raise altitude\nSUMMARY: Raised the takeoff altitude.\nTESTS: passed";

/** A pretend GitHub that keeps PRs in memory and reads head commits from the bare remote. */
class FakePrApi implements PullRequestApi {
  prs = new Map<number, { branch: string; state: "open" | "closed"; merged: boolean; mergeable: PrState["mergeable"] }>();
  calls: string[] = [];
  merges: Array<{ number: number; sha: string }> = [];
  overrideHeadSha: string | null = null;
  openGate: Promise<void> | null = null; // when set, openPr waits on it (simulates a slow API)

  constructor(private readonly bare: string) {}

  async openPr(_ref: RepoRef, opts: { branch: string }): Promise<{ number: number; url: string }> {
    this.calls.push("openPr");
    if (this.openGate) await this.openGate;
    for (const [number, pr] of this.prs) if (pr.branch === opts.branch && pr.state === "open") return { number, url: `https://github.com/me/r/pull/${number}` };
    const number = this.prs.size + 1;
    this.prs.set(number, { branch: opts.branch, state: "open", merged: false, mergeable: "clean" });
    return { number, url: `https://github.com/me/r/pull/${number}` };
  }

  async getPr(_ref: RepoRef, number: number): Promise<PrState> {
    const pr = this.prs.get(number)!;
    const headSha = this.overrideHeadSha ?? execFileSync("git", ["--git-dir", this.bare, "rev-parse", `refs/heads/${pr.branch}`]).toString().trim();
    return { state: pr.state, merged: pr.merged, mergeable: pr.mergeable, headSha };
  }

  async mergePr(_ref: RepoRef, number: number, _title: string, sha: string): Promise<void> {
    this.calls.push("mergePr");
    this.merges.push({ number, sha });
    const pr = this.prs.get(number)!;
    pr.merged = true;
    pr.state = "closed";
  }

  async closePr(_ref: RepoRef, number: number): Promise<void> {
    this.calls.push(`closePr:${number}`);
    this.prs.get(number)!.state = "closed";
  }

  async deleteBranch(): Promise<void> {
    this.calls.push("deleteBranch");
  }
}

/** A real repo with a bare `origin`, a fake GitHub, and a harness wired to both. */
function setup(overrides: Partial<Config> = {}) {
  const dir = makeGitRepo();
  const bare = mkdtempSync(path.join(tmpdir(), "agentchat-origin-"));
  execFileSync("git", ["init", "-q", "--bare", bare]);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
  git("remote", "add", "origin", bare);
  git("push", "-q", "origin", "main");
  git("fetch", "-q", "origin");
  const gh = new FakePrApi(bare);
  const h = makeHarness(
    [{ id: "r", displayName: "R", path: dir, remote: "git@github.com:me/r.git", defaultBranch: "main", defaultAgent: "claude", testCommand: "npm test" }],
    undefined,
    overrides,
    null,
    gh,
  );
  return { h, gh, dir, bare, git };
}

async function start(h: ReturnType<typeof setup>["h"], text = "@Claude raise the altitude"): Promise<string> {
  const res = await h.app.request("/repos/r/messages", { method: "POST", headers: AUTH, body: JSON.stringify({ text }) });
  return ((await res.json()) as { task: { id: string } }).task.id;
}

const post = (h: ReturnType<typeof setup>["h"], url: string, body?: object) =>
  h.app.request(url, { method: "POST", headers: AUTH, body: body ? JSON.stringify(body) : undefined });

const editAltitude = (value: number) =>
  async function* (opts: RunOptions): AsyncGenerator<AgentEvent> {
    writeFileSync(path.join(opts.cwd, "flight.py"), `ALTITUDE = ${value}\n\ndef takeoff():\n    return ALTITUDE\n`);
    yield { type: "done", summary: DONE };
  };

describe("PR path with GitHub", () => {
  it("pushes, opens a PR, and merges exactly the reviewed commit", async () => {
    const { h, gh, bare } = setup();
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    const task = h.store.getTask(id)!;
    assert.equal(task.prNumber, 1);
    const pushed = execFileSync("git", ["--git-dir", bare, "rev-parse", `refs/heads/${task.branch}`]).toString().trim();

    const res = await post(h, `/tasks/${id}/merge`);
    assert.equal(res.status, 200);
    assert.deepEqual(gh.merges, [{ number: 1, sha: pushed }]);
    assert.equal(h.store.getTask(id)!.status, "merged");
    assert.equal(existsSync(task.worktreePath!), false, "worktree cleaned up");
  });

  it("two Merge taps at once merge once and say 'merged' once", async () => {
    // A double tap (or a tap while the PR watcher notices the merge) used to
    // post "Already merged on GitHub." and "Merged PR #1" for one task.
    const { h, gh } = setup();
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");

    const [a, b] = await Promise.all([post(h, `/tasks/${id}/merge`), post(h, `/tasks/${id}/merge`)]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    // A late third tap, after it's done, is harmless too.
    assert.equal((await post(h, `/tasks/${id}/merge`)).status, 200);

    assert.equal(gh.merges.length, 1);
    const notes = h.store.listTaskMessages(id).filter((m) => m.kind === "system" && /merged/i.test(m.text));
    assert.deepEqual(notes.map((m) => m.text), ["Merged PR #1 into main."]);
  });

  it("says 'Opening a pull request…' live while the PR is being opened", async () => {
    // So the chat doesn't look stuck between the agent's last step and the
    // result card with View Diff | Merge.
    const { h } = setup();
    const steps: string[] = [];
    const unsubscribe = bus.subscribe((event) => {
      if (event.type === "task.progress") steps.push(event.data.text);
    });
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    unsubscribe();
    assert.ok(steps.includes("Opening a pull request…"), `steps were: ${steps.join(" | ")}`);
  });

  it("refuses to merge a task that isn't ready for review", async () => {
    const { h, gh } = setup();
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    h.store.updateTask(id, { status: "stopped" }); // e.g. a follow-up was stopped mid-way
    const res = await post(h, `/tasks/${id}/merge`);
    assert.equal(res.status, 409);
    assert.equal(gh.merges.length, 0);
  });

  it("refuses to merge when GitHub's branch isn't the commit I reviewed", async () => {
    const { h, gh } = setup();
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    gh.overrideHeadSha = "0000000000000000000000000000000000000000";
    const res = await post(h, `/tasks/${id}/merge`);
    assert.equal(res.status, 409);
    assert.match(((await res.json()) as { message: string }).message, /doesn't match/);
    assert.equal(gh.merges.length, 0);
  });

  it("Reject while the PR is being opened waits, then closes that PR", async () => {
    const { h, gh } = setup();
    let release!: () => void;
    gh.openGate = new Promise((r) => (release = r));
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => gh.calls.includes("openPr")); // stuck inside openPr

    const rejecting = post(h, `/tasks/${id}/reject`);
    await new Promise((r) => setTimeout(r, 50));
    release();
    assert.equal((await rejecting).status, 200);

    const task = h.store.getTask(id)!;
    assert.equal(task.status, "rejected");
    assert.ok(gh.calls.includes(`closePr:${task.prNumber}`), "the PR opened during the race is closed");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(h.store.getTask(id)!.status, "rejected", "the finished run didn't flip it back to in_review");
  });

  it("Reject deletes nothing when GitHub won't close the PR", async () => {
    const { h, gh } = setup();
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    gh.closePr = async () => {
      throw new Error("GitHub is down");
    };
    const res = await post(h, `/tasks/${id}/reject`);
    assert.equal(res.status, 502);
    const task = h.store.getTask(id)!;
    assert.equal(task.status, "in_review");
    assert.ok(task.worktreePath && existsSync(task.worktreePath), "the worktree is still there");
  });
});

describe("questions", () => {
  it("two questions at once are answered in order and the run finishes", async () => {
    const { h } = setup();
    const answers: string[] = [];
    h.agents.claude.script = async function* (opts) {
      const [a, b] = await Promise.all([opts.askUser({ text: "Q1?" }), opts.askUser({ text: "Q2?" })]);
      answers.push(a, b);
      writeFileSync(path.join(opts.cwd, "flight.py"), "ALTITUDE = 20\n");
      yield { type: "done", summary: DONE };
    };
    const id = await start(h);
    await eventually(() => h.store.listTaskMessages(id).filter((m) => m.kind === "question").length === 2);
    await post(h, `/tasks/${id}/messages`, { text: "first" });
    assert.equal(h.store.getTask(id)!.status, "waiting_on_user", "still needs me for Q2");
    await post(h, `/tasks/${id}/messages`, { text: "second" });
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    assert.deepEqual(answers, ["first", "second"]);
  });
});

describe("run limits", () => {
  it("stops a run that works longer than RUN_TIMEOUT, as an error", async () => {
    const { h } = setup({ runTimeoutMs: 150 });
    h.agents.claude.script = async function* (opts) {
      await new Promise((r) => opts.signal.addEventListener("abort", r));
    };
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "error");
    assert.match(h.store.getTask(id)!.error!, /RUN_TIMEOUT_MINUTES/);
    assert.equal(h.manager.isActive(id), false, "the run slot is free again");
  });

  it("doesn't count time spent waiting for my answer", async () => {
    // Worktree setup counts as work, so leave room for it; the wait below is 3x longer.
    const { h } = setup({ runTimeoutMs: 600 });
    h.agents.claude.script = async function* (opts) {
      await opts.askUser({ text: "Which file?" });
      yield { type: "done", summary: "SUMMARY: ok\nTESTS: not_run" };
    };
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "waiting_on_user");
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(h.store.getTask(id)!.status, "waiting_on_user");
    await post(h, `/tasks/${id}/messages`, { text: "flight.py" });
    await eventually(() => h.store.getTask(id)!.status === "done");
  });
});

describe("Fix conflicts", () => {
  it("never commits or ships conflict markers, even after repeated failed attempts", async () => {
    const { h, dir, git } = setup();
    h.agents.claude.script = async function* (opts) {
      writeFileSync(path.join(opts.cwd, "flight.py"), "ALTITUDE = 20\n\ndef takeoff():\n    return ALTITUDE\n");
      // main moves under us, on the same line, and reaches origin
      writeFileSync(path.join(dir, "flight.py"), "ALTITUDE = 30\n\ndef takeoff():\n    return ALTITUDE\n");
      git("commit", "-qam", "main moved");
      git("push", "-q", "origin", "main");
      yield { type: "done", summary: DONE };
    };
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "conflicted");

    // The agent gives up without resolving, twice.
    h.agents.claude.script = async function* () {
      yield { type: "done", summary: "SUMMARY: I could not resolve it.\nTESTS: not_run" };
    };
    for (const round of [1, 2]) {
      const runsBefore = h.agents.claude.runs.length;
      await post(h, `/tasks/${id}/fix-conflicts`);
      await eventually(() => h.agents.claude.runs.length > runsBefore && !h.manager.isActive(id));
      const t = h.store.getTask(id)!;
      assert.equal(t.status, "conflicted", `round ${round}: still conflicted, not in review`);
      assert.deepEqual(t.conflictFiles, ["flight.py"]);
      const committed = execFileSync("git", ["show", "HEAD:flight.py"], { cwd: t.worktreePath! }).toString();
      assert.ok(!committed.includes("<<<<<<<"), `round ${round}: markers never committed`);
      assert.match(h.agents.claude.runs.at(-1)!.prompt, /flight\.py/, `round ${round}: the prompt names the file`);
    }

    // Third time the agent really resolves it → back to review, clean.
    h.agents.claude.script = async function* (opts) {
      writeFileSync(path.join(opts.cwd, "flight.py"), "ALTITUDE = 30\n\ndef takeoff():\n    return ALTITUDE\n");
      execFileSync("git", ["add", "flight.py"], { cwd: opts.cwd });
      execFileSync("git", ["-c", "core.editor=true", "rebase", "--continue"], { cwd: opts.cwd, stdio: "pipe" });
      yield { type: "done", summary: "SUMMARY: Kept main's value.\nTESTS: passed" };
    };
    await post(h, `/tasks/${id}/fix-conflicts`);
    await eventually(() => !h.manager.isActive(id) && h.store.getTask(id)!.status !== "running" && h.store.getTask(id)!.status !== "queued");
    const t = h.store.getTask(id)!;
    assert.ok(["in_review", "done"].includes(t.status), `ended as ${t.status}`);
    assert.ok(!readFileSync(path.join(t.worktreePath!, "flight.py"), "utf8").includes("<<<<<<<"));
  });
});

describe("PR watcher", () => {
  it("picks up merged, closed and newly conflicting PRs", async () => {
    const { h, gh } = setup();
    const ids: string[] = [];
    for (const value of [11, 12, 13]) {
      h.agents.claude.script = editAltitude(value);
      const id = await start(h, `@Claude set altitude ${value}`);
      await eventually(() => h.store.getTask(id)!.status === "in_review");
      ids.push(id);
    }
    const prOf = (id: string) => gh.prs.get(h.store.getTask(id)!.prNumber!)!;
    Object.assign(prOf(ids[0]!), { merged: true, state: "closed" });
    prOf(ids[1]!).state = "closed";
    prOf(ids[2]!).mergeable = "conflicting";

    const watcher = new PrWatcher(h.config, h.store, h.registry, gh, h.manager);
    await watcher.checkRepo("r");
    assert.deepEqual(ids.map((id) => h.store.getTask(id)!.status), ["merged", "rejected", "conflicted"]);
  });
});

describe("after cleanup and conflict recovery", () => {
  it("GET /diff on a merged task is a clear 409, not a crash", async () => {
    const { h } = setup();
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    await post(h, `/tasks/${id}/merge`);
    const res = await h.app.request(`/tasks/${id}/diff`, { headers: AUTH });
    assert.equal(res.status, 409);
    assert.equal(h.store.getTask(id)!.worktreePath, null);
  });

  it("a conflicted task goes back to review when GitHub says it merges cleanly again (and the worktree agrees)", async () => {
    const { h, gh } = setup();
    h.agents.claude.script = editAltitude(20);
    const id = await start(h);
    await eventually(() => h.store.getTask(id)!.status === "in_review");
    const watcher = new PrWatcher(h.config, h.store, h.registry, gh, h.manager);

    // Leftover local edits (e.g. unresolved markers): stays conflicted.
    h.store.updateTask(id, { status: "conflicted" });
    const wt = h.store.getTask(id)!.worktreePath!;
    writeFileSync(path.join(wt, "flight.py"), "<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> x\n");
    await watcher.checkRepo("r");
    assert.equal(h.store.getTask(id)!.status, "conflicted");

    // Clean worktree, same commit as the PR: back to review.
    execFileSync("git", ["checkout", "--", "flight.py"], { cwd: wt });
    await watcher.checkRepo("r");
    assert.equal(h.store.getTask(id)!.status, "in_review");
  });

  it("names a merged task as the cause only if it touched a conflicting file", async () => {
    const { h, dir, git } = setup();
    // Task A: edits nav.py and gets merged.
    h.agents.claude.script = async function* (opts) {
      writeFileSync(path.join(opts.cwd, "nav.py"), "HEADING = 1\n");
      yield { type: "done", summary: "TITLE: Add nav\nSUMMARY: nav\nTESTS: passed" };
    };
    const a = await start(h, "@Claude add nav");
    await eventually(() => h.store.getTask(a)!.status === "in_review");
    await post(h, `/tasks/${a}/merge`);
    // Task B conflicts on flight.py because of a commit A didn't make.
    h.agents.claude.script = async function* (opts) {
      writeFileSync(path.join(opts.cwd, "flight.py"), "ALTITUDE = 20\n\ndef takeoff():\n    return ALTITUDE\n");
      writeFileSync(path.join(dir, "flight.py"), "ALTITUDE = 30\n\ndef takeoff():\n    return ALTITUDE\n");
      git("commit", "-qam", "someone else");
      git("push", "-q", "origin", "main");
      yield { type: "done", summary: DONE };
    };
    const b = await start(h);
    await eventually(() => h.store.getTask(b)!.status === "conflicted");
    const notice = h.store.listTaskMessages(b).find((m) => m.meta?.conflict)!;
    assert.equal(notice.meta!.causeTaskId, null, "A only touched nav.py, so it isn't blamed");
    assert.ok(!notice.text.includes("Add nav"));
  });
});

describe("overlap warnings", () => {
  it("warn while both agents are still working, not only when one finishes", async () => {
    const { h } = setup();
    // Task 1 edits flight.py, then waits on a question (stays active).
    h.agents.claude.script = async function* (opts) {
      writeFileSync(path.join(opts.cwd, "flight.py"), "ALTITUDE = 20\n");
      yield { type: "progress", text: "Editing flight.py", meaningful: true };
      await opts.askUser({ text: "Continue?" });
      yield { type: "done", summary: DONE };
    };
    const first = await start(h, "@Claude edit flight");
    await eventually(() => h.store.getTask(first)!.status === "waiting_on_user");
    await eventually(() => h.store.getTask(first)!.changedFiles.includes("flight.py"));

    // Task 2 (Cursor) edits the same file.
    h.agents.cursor.script = async function* (opts) {
      writeFileSync(path.join(opts.cwd, "flight.py"), "ALTITUDE = 30\n");
      yield { type: "progress", text: "Editing flight.py", meaningful: true };
      await new Promise((r) => opts.signal.addEventListener("abort", r));
    };
    const second = await start(h, "@Cursor edit flight too");
    await eventually(() => h.store.listTaskMessages(second).some((m) => m.text.startsWith("Heads up")));
    assert.ok(h.store.listTaskMessages(first).some((m) => m.text.startsWith("Heads up")));
    await h.manager.stopAll();
  });
});
