// agents/claude.ts: drives Claude Code through the Claude Agent SDK.
//
// The SDK runs the same agent as the `claude` CLI, using this machine's
// Claude Code login. `query()` returns an async stream of messages:
//   system/init  → carries the session id (saved so follow-ups can resume)
//   assistant    → text and tool calls (turned into progress lines)
//   result       → the final answer (or an error)
// Permissions come through the `canUseTool` callback, which is where we
// apply the safe list and forward everything else to my phone.

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { query, type CanUseTool, type Options, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "../config.js";
import { gitCommonDirOf, gitDirOf } from "../git.js";
import { buildClaudeEnv } from "./claudeEnv.js";
import { EDIT_TOOLS, HARMLESS_TOOLS, isApproval, isInside, isSafeCommand, READ_TOOLS, toolPath } from "./permissions.js";
import type { AgentAdapter, AgentEvent, RunOptions } from "./types.js";

export class ClaudeAdapter implements AgentAdapter {
  readonly name = "claude" as const;
  readonly displayName = "Claude";
  readonly supportsQuestions = true;

  constructor(private readonly config: Config) {}

  // `async *` makes this an async generator: it can `await` things and
  // `yield` events one at a time to whoever is looping over it.
  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    // The SDK takes an AbortController, while we're handed an AbortSignal;
    // bridge the two so Stop on the phone ends the run.
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    opts.signal.addEventListener("abort", onAbort, { once: true });

    const stream = query({
      prompt: opts.prompt,
      options: {
        cwd: opts.cwd,
        resume: opts.sessionId,
        abortController,
        // "default" mode: anything without a matching allow rule comes to
        // canUseTool below, rather than being auto-accepted.
        permissionMode: "default",
        canUseTool: this.permissionHandler(opts),
        // Load NO settings files. Not my personal ~/.claude (broad allow
        // rules would bypass the safe list), and not the repo's own
        // .claude/settings.json either: a cloned repo could ship allow
        // rules or hooks that run commands. "project" would also pull in
        // CLAUDE.md files from *parent* folders (e.g. this AgentChat repo's
        // own CLAUDE.md, if worktrees live under it). The repo's CLAUDE.md
        // is still useful context, so it's appended by hand below.
        settingSources: [],
        systemPrompt: { type: "preset", preset: "claude_code", append: repoInstructions(opts.cwd) },
        // Hard stop for a runaway agent (each turn = one model reply). The
        // run then ends with an "error_max_turns" result → an error bubble.
        maxTurns: this.config.maxTurns,
        // Bash runs inside the macOS/Linux sandbox (see sandboxFor below).
        sandbox: await sandboxFor(opts.cwd),
        // process.env minus server secrets and anything that would hijack the login (see claudeEnv.ts).
        env: buildClaudeEnv(this.config),
      },
    });

    let sessionId: string | undefined;
    try {
      for await (const message of stream) {
        if (message.type === "system" && message.subtype === "init") {
          sessionId = message.session_id;
          yield { type: "session", sessionId };
        } else if (message.type === "assistant" && message.parent_tool_use_id === null) {
          // Only the main agent's messages; subagents' chatter would be noise.
          for (const block of message.message.content) {
            if (block.type === "text" && block.text.trim()) {
              yield { type: "progress", text: firstLine(block.text) };
            } else if (block.type === "tool_use") {
              yield describeToolCall(block.name, block.input as Record<string, unknown>);
            }
          }
        } else if (message.type === "result") {
          yield resultToEvent(message, sessionId);
          return;
        }
      }
    } catch (err) {
      if (opts.signal.aborted) return; // Stop was tapped; not an error
      yield { type: "error", message: (err as Error).message };
    } finally {
      opts.signal.removeEventListener("abort", onAbort);
    }
  }

  /** The safe list (permissions.ts) + forwarding everything else to me. */
  private permissionHandler(opts: RunOptions): CanUseTool {
    return async (toolName, input): Promise<PermissionResult> => {
      // The agent asking me a multiple-choice question (Claude's built-in tool).
      if (toolName === "AskUserQuestion") return this.answerQuestions(input, opts);

      if (READ_TOOLS.has(toolName) || EDIT_TOOLS.has(toolName)) {
        const target = toolPath(input);
        if (!target || isInside(opts.cwd, target)) return { behavior: "allow", updatedInput: input };
        // Hard rule: never outside the worktree, not even if I say yes.
        return { behavior: "deny", message: `Only files inside ${opts.cwd} may be accessed.` };
      }
      if (HARMLESS_TOOLS.has(toolName)) return { behavior: "allow", updatedInput: input };

      const command = typeof input.command === "string" ? input.command : null;
      if (toolName === "Bash" && command && isSafeCommand(command, opts.testCommand)) {
        return { behavior: "allow", updatedInput: input };
      }

      // Not on the safe list: ask me.
      const what = command ? `run \`${command}\`` : `use ${toolName}${summarizeInput(input)}`;
      const reply = await opts.askUser({ text: `Claude wants to ${what}. Allow?`, options: ["Allow", "Deny"] });
      return isApproval(reply)
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: `The user declined: "${reply}". Find another way or explain what you need.` };
    };
  }

  /** Forwards each AskUserQuestion question to the phone and returns my answers. */
  private async answerQuestions(input: Record<string, unknown>, opts: RunOptions): Promise<PermissionResult> {
    const questions = Array.isArray(input.questions) ? (input.questions as Array<Record<string, unknown>>) : [];
    const answers: Record<string, string> = {};
    for (const q of questions) {
      const text = String(q.question ?? "");
      const options = Array.isArray(q.options)
        ? (q.options as Array<Record<string, unknown>>).map((o) => String(o.label ?? "")).filter(Boolean)
        : [];
      answers[text] = await opts.askUser({ text, options });
    }
    // Per the SDK's AskUserQuestion types, answers go back as
    // { "<question text>": "<answer>" } in the tool's input.
    return { behavior: "allow", updatedInput: { ...input, answers } };
  }
}

/**
 * The repo's own CLAUDE.md (only the one at the worktree root), as extra
 * system-prompt text. Since settingSources is empty, the SDK no longer
 * loads it for us. Capped so a huge file can't crowd out the task.
 */
export function repoInstructions(cwd: string): string | undefined {
  const file = path.join(cwd, "CLAUDE.md");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8").slice(0, 20_000);
  return `# Project instructions (CLAUDE.md from this repo)\n\n${text}`;
}

/**
 * Sandbox settings for Claude's Bash tool. The safe list (permissions.ts)
 * decides *whether* a command runs without asking; the sandbox limits *what
 * it can touch* once it runs. That matters most for the test command: the
 * agent can edit the tests, so "run the tests" can mean "run anything".
 *
 * - Writes: only the worktree (the default), plus the few parts of the
 *   shared .git that `git add` / `git rebase --continue` need: the object
 *   store, this worktree's private git dir, and agent/* branch refs. NOT
 *   .git/config or .git/hooks: a hook planted there would run outside the
 *   sandbox the next time the *server* runs git.
 * - Reads: secrets on this Mac (server/.env, SSH keys, cloud CLIs' logins) are blocked.
 * - The Claude login token is removed from sandboxed commands' environment.
 * - allowUnsandboxedCommands: false, so the model can't opt out per command,
 *   and failIfUnavailable: true, so a broken sandbox fails the run instead
 *   of silently running unprotected.
 *
 * Network access from sandboxed commands is left to the sandbox's default
 * (new hosts are asked about, which reaches my phone through canUseTool).
 */
async function sandboxFor(cwd: string): Promise<NonNullable<Options["sandbox"]>> {
  const commonDir = await gitCommonDirOf(cwd);
  const privateDir = await gitDirOf(cwd);
  const home = os.homedir();
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    filesystem: {
      allowWrite: [
        path.join(commonDir, "objects"),
        privateDir,
        path.join(commonDir, "refs", "heads", "agent"),
        path.join(commonDir, "logs", "refs", "heads", "agent"),
      ],
      denyWrite: [path.join(commonDir, "config"), path.join(commonDir, "hooks")],
      denyRead: [
        path.resolve(process.cwd(), ".env"),
        path.join(home, ".ssh"),
        path.join(home, ".aws"),
        path.join(home, ".config", "gh"),
        path.join(home, ".netrc"),
      ],
    },
    credentials: { envVars: [{ name: "CLAUDE_CODE_OAUTH_TOKEN", mode: "deny" }] },
  };
}

/**
 * Maps the SDK's final `result` message to done/error.
 *
 * Careful: a failed turn can still have subtype "success". Per the SDK's
 * types, `is_error: true` means `result` holds the *error text* (e.g.
 * "Failed to authenticate: OAuth session expired…"). Treating that as done
 * made the server commit and open a PR after a run that never started.
 */
export function resultToEvent(
  message: { subtype: string; is_error: boolean; result?: string; errors?: string[] },
  sessionId: string | undefined,
): AgentEvent {
  if (message.subtype === "success" && !message.is_error) {
    return { type: "done", summary: message.result ?? "", sessionId };
  }
  // Error results (subtype "error_during_execution" etc.) have no `result`
  // text; the real reason is in `errors`, e.g. "No conversation found with
  // session ID: …". Without it the bubble only said "error during execution".
  const detail = message.result?.trim() || message.errors?.filter(Boolean).join("; ").trim() || message.subtype.replace(/_/g, " ");
  return { type: "error", message: `Claude failed: ${detail}` };
}

/** Turns a tool call into a one-line progress update ("Editing flight.py"). */
export function describeToolCall(name: string, input: Record<string, unknown>): AgentEvent {
  const file = toolPath(input);
  const short = file ? file.split("/").slice(-2).join("/") : "";
  switch (name) {
    case "Read":
      return { type: "progress", text: `Reading ${short}` };
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return { type: "progress", text: `Editing ${short}`, detail: editPreview(input), meaningful: true };
    case "Grep":
    case "Glob":
      return { type: "progress", text: `Searching for ${String(input.pattern ?? "")}` };
    case "Bash":
      return { type: "progress", text: `$ ${String(input.command ?? "")}`, meaningful: true };
    case "TodoWrite":
      return { type: "progress", text: "Planning next steps" };
    default:
      return { type: "progress", text: `Using ${name}` };
  }
}

/** A tiny -/+ preview of an Edit, for the demo Terminal window. */
function editPreview(input: Record<string, unknown>): string | undefined {
  const oldText = typeof input.old_string === "string" ? input.old_string : null;
  const newText = typeof input.new_string === "string" ? input.new_string : typeof input.content === "string" ? input.content : null;
  if (newText === null) return undefined;
  const take = (s: string, sign: string) =>
    s.split("\n").slice(0, 4).map((l) => `${sign} ${l}`).join("\n");
  return [oldText ? take(oldText, "-") : null, take(newText, "+")].filter(Boolean).join("\n");
}

function summarizeInput(input: Record<string, unknown>): string {
  const url = input.url ?? input.query;
  return typeof url === "string" ? ` (${url})` : "";
}

function firstLine(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 160 ? line.slice(0, 157) + "…" : line;
}
