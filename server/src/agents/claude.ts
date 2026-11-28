// agents/claude.ts: drives Claude Code through the Claude Agent SDK.
//
// The SDK runs the same agent as the `claude` CLI, using this machine's
// Claude Code login. `query()` returns an async stream of messages:
//   system/init  → carries the session id (saved so follow-ups can resume)
//   assistant    → text and tool calls (turned into progress lines)
//   result       → the final answer (or an error)
// Permissions come through the `canUseTool` callback, which is where we
// apply the safe list and forward everything else to my phone.

import { query, type CanUseTool, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "../config.js";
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
        // Load only the target repo's project settings + CLAUDE.md, not my
        // personal ~/.claude settings, whose broad allow rules would bypass
        // the safe list.
        settingSources: ["project"],
        systemPrompt: { type: "preset", preset: "claude_code" },
        env: {
          ...process.env,
          GIT_EDITOR: "true", // lets `git rebase --continue` run without opening an editor
          ...(this.config.claudeConfigDir ? { CLAUDE_CONFIG_DIR: this.config.claudeConfigDir } : {}),
        },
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
          if (message.subtype === "success") {
            yield { type: "done", summary: message.result, sessionId };
          } else {
            yield { type: "error", message: `Claude stopped: ${message.subtype.replace(/_/g, " ")}` };
          }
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
