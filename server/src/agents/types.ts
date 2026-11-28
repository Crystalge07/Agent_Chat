// agents/types.ts: the one interface every coding agent implements.
//
// The rest of the server only ever talks to an `AgentAdapter`. It never
// knows whether it's driving the Claude Agent SDK, the Cursor CLI or the
// Codex CLI. Adding a fourth agent means writing one new file.
//
// Small change from the PRD sketch: instead of separate start/resume/stop
// methods, there's one `run()` that takes an optional sessionId (resume if
// present) and an AbortSignal (stop). That keeps each adapter to one code path.

import type { AgentName } from "../config.js";

export interface AgentQuestion {
  text: string;
  options?: string[]; // shown as reply chips in the app
}

export interface RunOptions {
  cwd: string; // the task's worktree; the agent must stay inside it
  prompt: string;
  sessionId?: string; // resume this agent's earlier session (keeps context)
  testCommand?: string; // the repo's tests, which the agent may run freely
  signal: AbortSignal; // aborted when I tap Stop
  /**
   * Called when the agent asks a question or needs a permission. Resolves
   * with my reply from the phone. The agent waits meanwhile. This is how
   * "never auto-approve" works: anything not on the safe list comes here.
   */
  askUser: (question: AgentQuestion) => Promise<string>;
}

export type AgentEvent =
  | { type: "session"; sessionId: string } // as soon as the agent reports it, so Stop + resume works
  | { type: "progress"; text: string; detail?: string; meaningful?: boolean }
  | { type: "done"; summary: string; sessionId?: string }
  | { type: "error"; message: string };

export interface AgentAdapter {
  name: AgentName;
  displayName: string; // "Claude"
  /** True if this agent can forward permission requests to me (Claude can; the CLIs can't). */
  supportsQuestions: boolean;
  /** An async generator: the caller does `for await (const event of adapter.run(...))`. */
  run(opts: RunOptions): AsyncIterable<AgentEvent>;
}

/**
 * Appended to every prompt. Asking for a fixed ending format means the
 * server can pull out a PR title and summary the same way for every agent.
 */
export const RESULT_FORMAT_INSTRUCTIONS = `
When you are completely done, end your final message with exactly this block:

TITLE: <short imperative PR title, under 60 chars>
SUMMARY: <2-4 plain-English sentences: what you changed and why>
TESTS: <passed | failed | not_run>

Rules: only change files inside the current directory. Do not commit, push or create branches; the server handles git for you.`.trim();

export interface ParsedResult {
  title: string | null;
  summary: string;
  tests: "passed" | "failed" | "not_run" | null;
}

/** Pulls TITLE / SUMMARY / TESTS out of the agent's final message. */
export function parseResult(text: string): ParsedResult {
  const field = (name: string) => new RegExp(`^\\s*\\**${name}\\**:\\**\\s*(.+)$`, "im").exec(text)?.[1]?.trim() ?? null;
  // Agents often bold the labels in markdown ("**TITLE:** …"), so the
  // patterns allow stray asterisks around the label and colon.
  const tests = field("TESTS")?.toLowerCase().replace(/[^a-z_]/g, "");
  // If the agent ignored the format, fall back to the last paragraph.
  const fallback = text.trim().split(/\n\s*\n/).pop()?.trim() ?? "";
  // SUMMARY may wrap onto several lines, so take everything up to TESTS:.
  const summary = /^\s*\**SUMMARY\**:\**\s*([\s\S]+?)(?=^\s*\**TESTS\**:|$(?![\s\S]))/im.exec(text)?.[1]?.trim();
  return {
    title: field("TITLE"),
    summary: summary || fallback.slice(0, 600),
    tests: tests === "passed" || tests === "failed" || tests === "not_run" ? tests : null,
  };
}
