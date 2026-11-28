// agents/process.ts: runs a CLI agent and reads its JSON-lines output.
//
// Cursor's and Codex's CLIs both have a headless mode that prints one JSON
// object per line on stdout. This helper spawns the process, yields each
// parsed object, kills it on Stop, and reports a non-zero exit as an error.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { agentBaseEnv } from "./claudeEnv.js";

// Cursor and Codex have their own logins, so they don't need Claude's
// token either. Anything one agent doesn't need, it shouldn't be able to read.
const NOT_FOR_CLI_AGENTS = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

/** The environment for a CLI agent: no server secrets, no Claude credentials. */
export function cliAgentEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = agentBaseEnv(base);
  for (const key of NOT_FOR_CLI_AGENTS) delete env[key];
  env.GIT_EDITOR = "true";
  return env;
}

export type JsonLine = Record<string, unknown>;

export async function* runJsonLines(opts: {
  bin: string;
  args: string[];
  cwd: string;
  signal: AbortSignal;
}): AsyncGenerator<{ line: JsonLine } | { exit: number | null; stderr: string }> {
  // No shell: args go straight to the program, so a prompt containing quotes
  // or `$(...)` is just text. stdin is closed so the CLI can't wait for input.
  const child = spawn(opts.bin, opts.args, {
    cwd: opts.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: cliAgentEnv(),
  });

  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4000); // keep the tail for error messages
  });

  // A promise for the exit code. Starting it now means we can't miss the
  // "close" event while we're still reading lines.
  const exited = new Promise<number | null>((resolve) => {
    child.on("close", (code) => resolve(code));
    child.on("error", (err) => {
      stderr += `\n${err.message}`;
      resolve(-1);
    });
  });

  const kill = () => child.kill("SIGTERM");
  opts.signal.addEventListener("abort", kill, { once: true });

  try {
    // readline splits the stdout stream into lines for us.
    for await (const raw of createInterface({ input: child.stdout })) {
      const text = raw.trim();
      if (!text.startsWith("{")) continue; // ignore any non-JSON noise
      try {
        yield { line: JSON.parse(text) as JsonLine };
      } catch {
        // half-written or malformed line; skip it
      }
    }
    yield { exit: await exited, stderr };
  } finally {
    opts.signal.removeEventListener("abort", kill);
    if (child.exitCode === null) kill();
  }
}

/** Safely reads a nested string field, e.g. str(event, "item", "text"). */
export function str(obj: unknown, ...keys: string[]): string | null {
  let current: unknown = obj;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) return null;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" ? current : null;
}
