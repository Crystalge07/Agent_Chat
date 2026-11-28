// repos.test.ts: adding and removing repos from the app (New Conversation sheet).
// Uses real git: local repos, file:// "remotes" to clone from, and a fake
// GitHub API so nothing touches the network.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseCloneProgress } from "../src/git.js";
import type { GitHubRepoInfo, GitHubRepoSource, RepoRef } from "../src/github.js";
import { AUTH, eventually, makeGitRepo, makeHarness } from "./harness.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** A bare repo to clone from, like a GitHub remote but on disk. */
function makeBareRemote(): string {
  const src = makeGitRepo();
  const bare = `${src}-remote.git`;
  execFileSync("git", ["clone", "-q", "--bare", src, bare]);
  return bare;
}

/** A fake GitHub API that "hosts" me/hope-drone at a local bare repo. */
function fakeGitHub(bare: string): GitHubRepoSource & { getCalls: number } {
  const info: GitHubRepoInfo = {
    fullName: "me/hope-drone",
    name: "hope-drone",
    owner: "me",
    description: "Drone flight code",
    private: true,
    defaultBranch: "main",
    cloneUrl: `file://${bare}`,
    updatedAt: null,
  };
  return {
    getCalls: 0,
    async listRepos() {
      return [info, { ...info, fullName: "me/other", name: "other", description: null }];
    },
    async getRepo(ref: RepoRef) {
      this.getCalls++;
      if (ref.repo !== "hope-drone") throw new Error("404");
      return info;
    },
  };
}

async function post(h: ReturnType<typeof makeHarness>, body: unknown) {
  const res = await h.app.request("/repos", { method: "POST", headers: AUTH, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as { repoId: string; cloned: boolean; existing: boolean; repo: { id: string; displayName: string; defaultBranch: string }; message?: string } };
}

const chat = (h: ReturnType<typeof makeHarness>, repoId: string) => h.store.listRepoMessages(repoId, { limit: 50 }).map((m) => m.text);

describe("POST /repos with a local path", () => {
  it("adds a checkout on this Mac, detects its branch, and posts 'Added · ready'", async () => {
    const h = makeHarness([]);
    const repoDir = makeGitRepo();
    const first = await post(h, { path: repoDir });
    assert.equal(first.status, 201);
    assert.equal(first.body.cloned, false);
    assert.equal(first.body.repo.defaultBranch, "main");
    assert.deepEqual(chat(h, first.body.repoId), ["Added · ready"]);

    const list = (await (await h.app.request("/repos", { headers: AUTH })).json()) as Array<{ id: string }>;
    assert.deepEqual(list.map((r) => r.id), [first.body.repoId]);

    // Adding it again is a no-op that points at the same conversation.
    const again = await post(h, { path: repoDir });
    assert.equal(again.status, 200);
    assert.equal(again.body.existing, true);
    assert.equal(again.body.repoId, first.body.repoId);
  });

  it("works end to end: a task runs in the newly added repo", async () => {
    const h = makeHarness([]);
    const { body } = await post(h, { path: makeGitRepo() });
    h.agents.claude.script = async function* (opts) {
      writeFileSync(path.join(opts.cwd, "multiply.py"), "def multiply(a, b):\n    return a * b\n");
      yield { type: "done", summary: "TITLE: Add multiply\nSUMMARY: Added multiply().\nTESTS: not_run" };
    };
    const res = await h.app.request(`/repos/${body.repoId}/messages`, { method: "POST", headers: AUTH, body: JSON.stringify({ text: "@Claude add multiply" }) });
    const { task } = (await res.json()) as { task: { id: string } };
    await eventually(() => h.store.getTask(task.id)?.status === "in_review");
  });

  it("rejects relative paths, missing folders, non-git folders and task worktrees", async () => {
    const h = makeHarness([]);
    const plain = path.join(h.scratch, "not-a-repo");
    mkdirSync(plain);
    for (const p of ["code/repo", "/nope/nowhere", plain, path.join(h.config.worktreesDir, "x")]) {
      if (p.startsWith(h.config.worktreesDir)) execFileSync("git", ["init", "-q", p]);
      const { status } = await post(h, { path: p });
      assert.equal(status, 400, p);
    }
    assert.equal((await post(h, {})).status, 400);
    assert.equal((await post(h, { path: plain, url: "https://x" })).status, 400);
  });
});

describe("POST /repos with a URL", () => {
  it("clones into the clone folder, then reuses it instead of cloning twice", async () => {
    const h = makeHarness([]);
    const bare = makeBareRemote();
    const { status, body } = await post(h, { url: `file://${bare}` });
    assert.equal(status, 201);
    assert.equal(body.cloned, true);
    const dest = path.join(h.config.cloneDir, path.basename(bare, ".git"));
    assert.ok(existsSync(path.join(dest, "flight.py")));
    assert.equal(body.repo.defaultBranch, "main");
    assert.deepEqual(chat(h, body.repoId), ["Cloned · ready"]);

    const again = await post(h, { url: `file://${bare}` });
    assert.equal(again.body.existing, true);
    assert.equal(again.body.cloned, false);
  });

  it("rejects URLs git shouldn't be handed", async () => {
    const h = makeHarness([]);
    for (const url of ["ext::sh -c touch% /tmp/pwned", "-oProxyCommand=evil", "http://example.com/x.git", "/local/path", "https://a b"]) {
      assert.equal((await post(h, { url })).status, 400, url);
    }
  });

  it("parses git's clone progress lines", () => {
    assert.deepEqual(parseCloneProgress("Receiving objects:  45% (450/1000)\rReceiving objects:  46% (460/1000)\rremote: Counting objects: 100% (5/5), done.\n"), [
      { phase: "Receiving objects", percent: 45 },
      { phase: "Receiving objects", percent: 46 },
      { phase: "Counting objects", percent: 100 },
    ]);
  });
});

describe("POST /repos with a GitHub repo", () => {
  it("clones from GitHub, lists it as added, and doesn't re-clone", async () => {
    const bare = makeBareRemote();
    const github = fakeGitHub(bare);
    const h = makeHarness([], undefined, {}, github);

    const { status, body } = await post(h, { github: "me/hope-drone" });
    assert.equal(status, 201);
    assert.equal(body.cloned, true);
    assert.equal(body.repo.displayName, "Hope Drone");
    assert.ok(existsSync(path.join(h.config.cloneDir, "hope-drone", "flight.py")));

    // Its origin points at GitHub's clone URL, so PRs/pushes target the right repo.
    // (Here a file:// stand-in; the registry matches it via the remote.)
    const list = (await (await h.app.request("/github/repos?q=drone", { headers: AUTH })).json()) as Array<{ fullName: string; repoId: string | null }>;
    assert.deepEqual(list.map((r) => r.fullName), ["me/hope-drone"]);

    const again = await post(h, { github: "me/hope-drone" });
    assert.equal(again.body.cloned, false);
    assert.equal(again.body.repoId, body.repoId);
  });

  it("uses an existing checkout on the Mac instead of cloning", async () => {
    const h = makeHarness([], undefined, {}, fakeGitHub(makeBareRemote()));
    // ~/code/hope-drone (scanned folder) already has this repo checked out.
    const existing = path.join(h.config.localRepoDirs[0]!, "hope-drone");
    mkdirSync(h.config.localRepoDirs[0]!, { recursive: true });
    execFileSync("git", ["clone", "-q", makeGitRepo(), existing]);
    git(existing, "remote", "set-url", "origin", "https://github.com/me/hope-drone.git");

    const { body } = await post(h, { github: "me/hope-drone" });
    assert.equal(body.cloned, false);
    assert.equal(existsSync(path.join(h.config.cloneDir, "hope-drone")), false);
    assert.match(chat(h, body.repoId)[0]!, /^Using your existing copy at .*hope-drone · ready$/);
  });

  it("404s for repos the token can't see, 400 for bad names", async () => {
    const h = makeHarness([], undefined, {}, fakeGitHub(makeBareRemote()));
    assert.equal((await post(h, { github: "me/secret" })).status, 404);
    assert.equal((await post(h, { github: "not a repo" })).status, 400);
  });

  it("explains that GITHUB_TOKEN is needed when it isn't set", async () => {
    const h = makeHarness([]);
    const res = await h.app.request("/github/repos", { headers: AUTH });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { message: string }).message, /GITHUB_TOKEN/);
  });
});

describe("GET /local-repos", () => {
  it("finds checkouts up to two levels deep, skipping hidden folders and node_modules", async () => {
    const h = makeHarness([]);
    const root = h.config.localRepoDirs[0]!;
    const init = (rel: string) => {
      const dir = path.join(root, rel);
      mkdirSync(dir, { recursive: true });
      execFileSync("git", ["init", "-q", dir]);
      return dir;
    };
    const top = init("hope-drone");
    const nested = init("work/scanner");
    init("a/b/too-deep");
    init(".hidden/repo");
    init("node_modules/pkg");
    init("hope-drone/inner"); // inside a repo: not listed separately

    await post(h, { path: top });
    const found = (await (await h.app.request("/local-repos", { headers: AUTH })).json()) as Array<{ path: string; repoId: string | null }>;
    assert.deepEqual(found.map((r) => r.path), [top, nested]);
    assert.ok(found[0]!.repoId); // already added
    assert.equal(found[1]!.repoId, null);
  });
});

describe("DELETE /repos/:id", () => {
  it("hides the conversation but keeps history and files; re-adding brings it back", async () => {
    const h = makeHarness([]);
    const repoDir = makeGitRepo();
    const { body } = await post(h, { path: repoDir });

    const res = await h.app.request(`/repos/${body.repoId}`, { method: "DELETE", headers: AUTH });
    assert.equal(res.status, 200);
    const list = (await (await h.app.request("/repos", { headers: AUTH })).json()) as unknown[];
    assert.equal(list.length, 0);
    assert.ok(existsSync(path.join(repoDir, "flight.py"))); // files untouched
    assert.equal((await h.app.request(`/repos/${body.repoId}/messages`, { headers: AUTH })).status, 404);

    const back = await post(h, { path: repoDir });
    assert.equal(back.status, 201);
    assert.equal(back.body.repoId, body.repoId); // same conversation, history intact
    assert.deepEqual(chat(h, body.repoId), ["Added · ready", "Added back · ready"]);
  });

  it("refuses while an agent is working in the repo", async () => {
    const h = makeHarness([]);
    const { body } = await post(h, { path: makeGitRepo() });
    let release: (() => void) | null = null;
    h.agents.claude.script = async function* () {
      await new Promise<void>((resolve) => (release = resolve));
      yield { type: "done", summary: "TITLE: x\nSUMMARY: ok\nTESTS: not_run" };
    };
    await h.app.request(`/repos/${body.repoId}/messages`, { method: "POST", headers: AUTH, body: JSON.stringify({ text: "work" }) });
    await eventually(() => release !== null);
    assert.equal((await h.app.request(`/repos/${body.repoId}`, { method: "DELETE", headers: AUTH })).status, 409);
    release!();
  });
});

describe("default branch detection", () => {
  it("prefers main over a checked-out feature branch", async () => {
    const { detectDefaultBranch } = await import("../src/git.js");
    const dir = makeGitRepo();
    execFileSync("git", ["checkout", "-q", "-b", "feature/wip"], { cwd: dir });
    assert.equal(await detectDefaultBranch(dir), "main");
  });
});
