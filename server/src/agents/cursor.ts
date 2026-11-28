// agents/cursor.ts: drives the Cursor CLI in headless ("print") mode.
//
// Per Cursor's CLI docs (cursor.com/docs/cli/headless):
//   agent -p --output-format stream-json --workspace <dir> [--resume <chatId>] "<prompt>"
// prints NDJSON events: system/init (with session_id), assistant (text),
// tool_call started/completed, and a final result.
//
// Deliberately NO `--force`: that flag auto-approves every command, which
// breaks the "never auto-approve" rule. In print mode Cursor still writes
// files in the workspace, and anything needing approval is *rejected*
// (not silently allowed). The CLI has no way to forward a permission
// request to us, so supportsQuestions = false.

import type { Config } from "../config.js";
import { runJsonLines, str } from "./process.js";
import type { AgentAdapter, AgentEvent, RunOptions } from "./types.js";

export class CursorAdapter implements AgentAdapter {
  readonly name = "cursor" as const;
  readonly displayName = "Cursor";
  readonly supportsQuestions = false;

  constructor(private readonly config: Config) {}

  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    const args = ["-p", "--output-format", "stream-json", "--trust", "--workspace", opts.cwd];
    if (opts.sessionId) args.push("--resume", opts.sessionId);
    args.push(opts.prompt);

    let sessionId: string | undefined;
    let finalText: string | null = null;

    for await (const item of runJsonLines({ bin: this.config.cursorBin, args, cwd: opts.cwd, signal: opts.signal })) {
      if ("exit" in item) {
        if (opts.signal.aborted) return;
        if (finalText !== null) yield { type: "done", summary: finalText, sessionId };
        else yield { type: "error", message: cliError("Cursor", this.config.cursorBin, item.exit, item.stderr) };
        return;
      }
      const event = item.line;
      const type = str(event, "type");
      if (type === "system" && str(event, "subtype") === "init") {
        sessionId = str(event, "session_id") ?? undefined;
        if (sessionId) yield { type: "session", sessionId };
      } else if (type === "assistant") {
        const text = assistantText(event);
        if (text) yield { type: "progress", text: text.split("\n")[0]!.slice(0, 160) };
      } else if (type === "tool_call" && str(event, "subtype") === "started") {
        yield describeCursorTool(event);
      } else if (type === "result") {
        finalText = str(event, "result") ?? "";
        if (event.is_error === true) {
          yield { type: "error", message: finalText || "Cursor reported an error" };
          return;
        }
      }
    }
  }
}

/** assistant events carry message.content = [{ type: "text", text }]. */
function assistantText(event: Record<string, unknown>): string {
  const content = (event.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (typeof c === "object" && c && (c as { type?: unknown }).type === "text" ? String((c as { text?: unknown }).text ?? "") : ""))
    .join("")
    .trim();
}

/** tool_call.readToolCall / writeToolCall / function → a progress line. */
function describeCursorTool(event: Record<string, unknown>): AgentEvent {
  const call = (event.tool_call ?? {}) as Record<string, unknown>;
  const readPath = str(call, "readToolCall", "args", "path");
  if (readPath) return { type: "progress", text: `Reading ${readPath}` };
  const writePath = str(call, "writeToolCall", "args", "path");
  if (writePath) return { type: "progress", text: `Editing ${writePath}`, meaningful: true };
  const fn = str(call, "function", "name");
  return { type: "progress", text: fn ? `Using ${fn}` : "Working…", meaningful: Boolean(fn) };
}

export function cliError(name: string, bin: string, exit: number | null, stderr: string): string {
  if (exit === -1 && /ENOENT/.test(stderr)) {
    return `${name} CLI not found ("${bin}"). Install it and log in on this machine, or set the *_BIN path in .env.`;
  }
  const tail = stderr.trim().split("\n").slice(-3).join(" ");
  return `${name} exited with code ${exit}${tail ? `: ${tail}` : ""}`;
}
