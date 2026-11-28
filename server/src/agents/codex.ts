// agents/codex.ts: drives the OpenAI Codex CLI non-interactively.
//
// Per the Codex docs (non-interactive mode):
//   codex exec --json -C <dir> --sandbox workspace-write --skip-git-repo-check "<prompt>"
//   codex exec --json -C <dir> --sandbox workspace-write resume <SESSION_ID> "<prompt>"
// (flags go BEFORE `resume`). --json prints JSONL events:
//   thread.started { thread_id }          → the session id for resuming
//   item.started  { item: command_execution { command } }
//   item.completed { item: agent_message { text } }
//   turn.completed / turn.failed / error
//
// The "workspace-write" sandbox lets Codex edit files in the worktree only;
// in exec mode it never stops to ask, so anything outside the sandbox just
// fails. Like Cursor, it can't forward permission requests to us.

import type { Config } from "../config.js";
import { cliError } from "./cursor.js";
import { runJsonLines, str } from "./process.js";
import type { AgentAdapter, AgentEvent, RunOptions } from "./types.js";

export class CodexAdapter implements AgentAdapter {
  readonly name = "codex" as const;
  readonly displayName = "Codex";
  readonly supportsQuestions = false;

  constructor(private readonly config: Config) {}

  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    const args = ["exec", "--json", "-C", opts.cwd, "--sandbox", "workspace-write", "--skip-git-repo-check"];
    if (opts.sessionId) args.push("resume", opts.sessionId);
    args.push(opts.prompt);

    let sessionId: string | undefined;
    let lastMessage = "";
    let finished = false;

    for await (const item of runJsonLines({ bin: this.config.codexBin, args, cwd: opts.cwd, signal: opts.signal })) {
      if ("exit" in item) {
        if (opts.signal.aborted || finished) return;
        // Exited without turn.completed: success only if the exit code says so.
        if (item.exit === 0 && lastMessage) yield { type: "done", summary: lastMessage, sessionId };
        else yield { type: "error", message: cliError("Codex", this.config.codexBin, item.exit, item.stderr) };
        return;
      }
      const event = item.line;
      const type = str(event, "type");
      const itemType = str(event, "item", "type");

      if (type === "thread.started") {
        sessionId = str(event, "thread_id") ?? undefined;
        if (sessionId) yield { type: "session", sessionId };
      } else if (type === "item.started" && itemType === "command_execution") {
        yield { type: "progress", text: `$ ${str(event, "item", "command") ?? ""}`, meaningful: true };
      } else if (type === "item.completed" && itemType === "agent_message") {
        lastMessage = str(event, "item", "text") ?? lastMessage;
        yield { type: "progress", text: lastMessage.split("\n")[0]!.slice(0, 160) };
      } else if (type === "item.completed" && itemType && itemType !== "reasoning") {
        // File changes, MCP calls, etc. Their exact fields aren't documented,
        // so we report just the kind of step.
        yield { type: "progress", text: `Step: ${itemType.replace(/_/g, " ")}` };
      } else if (type === "turn.completed") {
        finished = true;
        yield { type: "done", summary: lastMessage, sessionId };
      } else if (type === "turn.failed" || type === "error") {
        finished = true;
        const message = str(event, "error", "message") ?? str(event, "message") ?? "Codex reported an error";
        yield { type: "error", message };
      }
    }
  }
}
