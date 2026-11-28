// claude-auth.test.ts: regressions from the first real run.
//  1. The Claude CLI got an empty CLAUDE_CONFIG_DIR (→ the worktree) and failed auth.
//  2. That failure came back as subtype "success" + is_error, was treated as
//     done, and the server committed the CLI's config files and opened a PR.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { resultToEvent } from "../src/agents/claude.js";
import { buildClaudeEnv, describeClaudeAuth } from "../src/agents/claudeEnv.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { AUTH, eventually, makeGitRepo, makeHarness, TOKEN } from "./harness.js";

describe("Claude auth environment", () => {
  it("drops an empty CLAUDE_CONFIG_DIR, API keys and parent-session vars; keeps the OAuth token", () => {
    const env = buildClaudeEnv(
      { claudeConfigDir: null },
      { PATH: "/bin", CLAUDE_CONFIG_DIR: "", CLAUDE_CODE_OAUTH_TOKEN: "tok", ANTHROPIC_API_KEY: "key", CLAUDE_CODE_SESSION_ID: "x", CLAUDECODE: "1" },
    );
    assert.equal("CLAUDE_CONFIG_DIR" in env, false);
    assert.equal("ANTHROPIC_API_KEY" in env, false);
    assert.equal("CLAUDE_CODE_SESSION_ID" in env, false);
    assert.equal("CLAUDECODE" in env, false);
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "tok");
    assert.equal(env.PATH, "/bin");
  });

  it("passes CLAUDE_CONFIG_DIR only when configured", () => {
    assert.equal(buildClaudeEnv({ claudeConfigDir: "/Users/me/.claude-x" }, {}).CLAUDE_CONFIG_DIR, "/Users/me/.claude-x");
  });

  it("describes the auth method without leaking the token", () => {
    const line = describeClaudeAuth({ claudeConfigDir: null }, { CLAUDE_CODE_OAUTH_TOKEN: "super-secret-value", ANTHROPIC_API_KEY: "k" });
    assert.match(line, /CLAUDE_CODE_OAUTH_TOKEN/);
    assert.match(line, /ignoring ANTHROPIC_API_KEY/);
    assert.ok(!line.includes("super-secret-value"));
  });

  it("treats empty CLAUDE_CONFIG_DIR as unset and rejects relative paths", () => {
    const repos = path.join(makeGitRepo(), "repos.json");
    writeFileSync(repos, "[]");
    assert.equal(loadConfig({ AUTH_TOKEN: TOKEN, REPOS_CONFIG: repos, CLAUDE_CONFIG_DIR: "" }).claudeConfigDir, null);
    assert.throws(() => loadConfig({ AUTH_TOKEN: TOKEN, REPOS_CONFIG: repos, CLAUDE_CONFIG_DIR: ".claude" }), ConfigError);
  });
});

describe("failed runs never ship", () => {
  it("maps is_error results to an error, even with subtype success", () => {
    const event = resultToEvent({ subtype: "success", is_error: true, result: "Failed to authenticate: OAuth session expired" }, "s1");
    assert.deepEqual(event, { type: "error", message: "Claude failed: Failed to authenticate: OAuth session expired" });
    assert.equal(resultToEvent({ subtype: "success", is_error: false, result: "ok" }, "s1").type, "done");
    assert.equal(resultToEvent({ subtype: "error_max_turns", is_error: true }, undefined).type, "error");
  });

  it("names the real reason for an error result (from `errors`), e.g. a session that can't be resumed", () => {
    // The exact shape the SDK returned for a resume of an unknown session.
    const event = resultToEvent({ subtype: "error_during_execution", is_error: true, result: "", errors: ["No conversation found with session ID: abc"] }, undefined);
    assert.deepEqual(event, { type: "error", message: "Claude failed: No conversation found with session ID: abc" });
  });

  for (const [name, finalEvent] of [
    ["an error event", { type: "error", message: "Claude failed: Failed to authenticate" }],
    ["no result at all", null],
  ] as const) {
    it(`does not commit, push or open a PR after ${name}`, async () => {
      const repoDir = makeGitRepo();
      const h = makeHarness([{ id: "sandbox", displayName: "Sandbox", path: repoDir, remote: "git@github.com:me/sandbox.git", defaultBranch: "main", defaultAgent: "claude" }]);
      h.agents.claude.script = async function* (opts) {
        // Junk the CLI left behind in the worktree (like the real run's cache files).
        writeFileSync(path.join(opts.cwd, "published-floor.json"), "{}\n");
        if (finalEvent) yield finalEvent;
      };
      const res = await h.app.request("/repos/sandbox/messages", { method: "POST", headers: AUTH, body: JSON.stringify({ text: "@Claude add multiply" }) });
      const { task } = (await res.json()) as { task: { id: string } };
      await eventually(() => h.store.getTask(task.id)?.status === "error");

      const failed = h.store.getTask(task.id)!;
      assert.equal(failed.prNumber, null);
      assert.ok(failed.error);
      // The branch still points at main's commit: nothing was committed.
      const branchSha = execFileSync("git", ["rev-parse", failed.branch!], { cwd: repoDir }).toString().trim();
      const mainSha = execFileSync("git", ["rev-parse", "main"], { cwd: repoDir }).toString().trim();
      assert.equal(branchSha, mainSha);
      const kinds = h.store.listTaskMessages(task.id).map((m) => m.kind);
      assert.ok(kinds.includes("error"));
      assert.ok(!kinds.includes("result"));
      assert.equal(h.notifier.sent.at(-1)?.kind, "error");
    });
  }
});
