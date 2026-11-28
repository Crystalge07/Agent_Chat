// security.test.ts: regressions for the guardrails found in the design/code
// review (secrets in the agent env, safe-list holes, loose approvals,
// secret files committed, risky config).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { repoInstructions } from "../src/agents/claude.js";
import { buildClaudeEnv } from "../src/agents/claudeEnv.js";
import { isApproval, isSafeCommand } from "../src/agents/permissions.js";
import { cliAgentEnv } from "../src/agents/process.js";
import { configWarnings } from "../src/config.js";
import { commitAll, isSensitivePath, structuredDiff } from "../src/git.js";
import { makeGitRepo } from "./harness.js";

const SERVER_ENV = {
  PATH: "/bin",
  AUTH_TOKEN: "auth",
  GITHUB_TOKEN: "gh",
  GH_TOKEN: "gh2",
  GITHUB_WEBHOOK_SECRET: "hook",
  NTFY_TOPIC: "topic",
  CLAUDE_CODE_OAUTH_TOKEN: "claude",
  OPENAI_API_KEY: "openai",
};

describe("agent environments", () => {
  it("Claude gets its own login but none of the server's secrets", () => {
    const env = buildClaudeEnv({ claudeConfigDir: null }, SERVER_ENV);
    for (const secret of ["AUTH_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "GITHUB_WEBHOOK_SECRET", "NTFY_TOPIC"]) assert.equal(secret in env, false, secret);
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "claude");
  });

  it("Cursor/Codex get neither the server's secrets nor Claude's token", () => {
    const env = cliAgentEnv(SERVER_ENV);
    for (const secret of ["AUTH_TOKEN", "GITHUB_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.equal(secret in env, false, secret);
    assert.equal(env.OPENAI_API_KEY, "openai"); // Codex's own login stays
  });
});

describe("safe list", () => {
  it("refuses read-only commands with flags that write files or run programs", () => {
    for (const cmd of ["git diff --output=x.txt", "git log --output=x", "git diff --ext-diff", "git show --textconv HEAD", "rg --pre bash x script.sh", "rg --pre=bash x"]) {
      assert.equal(isSafeCommand(cmd, "npm test"), false, cmd);
    }
  });

  it("allows listing branches but not deleting, renaming or creating them", () => {
    assert.ok(isSafeCommand("git branch", undefined));
    assert.ok(isSafeCommand("git branch -a", undefined));
    assert.ok(isSafeCommand("git branch --show-current", undefined));
    for (const cmd of ["git branch -D feature", "git branch -d feature", "git branch -m new", "git branch newbranch", "git branch -f main HEAD"]) {
      assert.equal(isSafeCommand(cmd, undefined), false, cmd);
    }
  });

  it("still allows the normal read-only commands and the test command", () => {
    for (const cmd of ["git diff", "git log --oneline -5", "rg TODO src", "npm test", "npm test -- flight"]) assert.ok(isSafeCommand(cmd, "npm test"), cmd);
  });
});

describe("approvals", () => {
  it("only a plain yes counts", () => {
    for (const yes of ["Allow", "allow", "yes", "Yes!", "ok", "OK.", "go ahead", "Do it", "  sure  "]) assert.ok(isApproval(yes), yes);
    for (const no of ["ok but don't delete anything", "okay what does that do?", "go ahead and also add tests", "sure, but why?", "y tho", "no", "Deny", "allowing that is risky"]) {
      assert.equal(isApproval(no), false, no);
    }
  });
});

describe("secret-looking files", () => {
  it("recognizes .env and keys, but not templates", () => {
    for (const p of [".env", "config/.env.local", "id_rsa", "deploy/server.pem", "certs/tls.key", ".netrc", "credentials.json"]) assert.ok(isSensitivePath(p), p);
    for (const p of [".env.example", "src/env.ts", "keyboard.py", "README.md"]) assert.equal(isSensitivePath(p), false, p);
  });

  it("are never committed or shown in the diff, while other files are", async () => {
    const dir = makeGitRepo();
    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    writeFileSync(path.join(dir, "flight.py"), "ALTITUDE = 20\n");
    writeFileSync(path.join(dir, ".env.example"), "SECRET=\n");

    const diff = await structuredDiff(dir, "main");
    assert.deepEqual(diff.files.map((f) => f.path).sort(), [".env.example", "flight.py"]);

    const result = await commitAll(dir, "change");
    assert.deepEqual(result, { committed: true, skipped: [".env"] });
    const committed = execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: dir }).toString().trim().split("\n").sort();
    assert.deepEqual(committed, [".env.example", "flight.py"]);
    assert.ok(existsSync(path.join(dir, ".env")), "the file itself is left alone");

    // Only the .env is left over: nothing to commit.
    assert.deepEqual(await commitAll(dir, "again"), { committed: false, skipped: [".env"] });
  });
});

describe("Claude settings isolation", () => {
  it("passes the repo's own CLAUDE.md as instructions, and nothing when there is none", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agentchat-md-"));
    assert.equal(repoInstructions(dir), undefined);
    writeFileSync(path.join(dir, "CLAUDE.md"), "Use tabs.");
    assert.match(repoInstructions(dir)!, /Use tabs\./);
  });
});

describe("config warnings", () => {
  it("warns about listening on every network and worktrees inside the AgentChat repo", () => {
    const serverDir = "/Users/me/agentchat/server";
    const risky = configWarnings({ host: "::", worktreesDir: "/Users/me/agentchat/.worktrees" }, serverDir);
    assert.equal(risky.length, 2);
    assert.deepEqual(configWarnings({ host: "100.64.0.1", worktreesDir: "/Users/me/agentchat-worktrees" }, serverDir), []);
  });
});
