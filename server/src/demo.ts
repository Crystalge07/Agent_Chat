// demo.ts: demo mode. A real macOS Terminal window per task (PRD 4.11).
//
// Agents run headless, so normally nothing is visible on the laptop. With
// DEMO_TERMINALS=true, starting (or resuming) a task opens a Terminal window
// running `npm run watch -- <taskId>`, which follows logs/<taskId>.log and
// prints it like a live terminal session. The window is view-only: closing
// it never stops the agent.

import { execFile } from "node:child_process";
import type { RepoConfig } from "./config.js";
import type { Task } from "./db/store.js";

export class DemoTerminals {
  // taskId → Terminal window id, so a follow-up reuses the same window.
  private readonly windows = new Map<string, number>();

  constructor(
    private readonly serverDir: string,
    private readonly autocloseSeconds: number,
  ) {}

  /** Opens the task's window, or brings the existing one to the front. */
  openForTask(task: Task, repo: RepoConfig): void {
    void this.open(task, repo).catch((err) => console.warn(`[demo] couldn't open Terminal: ${(err as Error).message}`));
  }

  private async open(task: Task, repo: RepoConfig): Promise<void> {
    const existing = this.windows.get(task.id);
    if (existing !== undefined && (await this.windowExists(existing))) {
      await osascript(`tell application "Terminal" to set index of window id ${existing} to 1`);
      return;
    }
    const agent = task.activeAgent ? task.activeAgent[0]!.toUpperCase() + task.activeAgent.slice(1) : "Agent";
    const title = `${repo.id} · ${agent} · ${task.title}`;
    // `do script` opens a new window running the command. We build the shell
    // command ourselves, so quote paths and ids for the shell first, then
    // escape that whole string for AppleScript.
    const command = `cd ${shellQuote(this.serverDir)} && npm run -s watch -- ${shellQuote(task.id)}`;
    const id = await osascript(
      [
        'tell application "Terminal"',
        "  activate",
        `  set newTab to do script ${appleString(command)}`,
        `  set custom title of newTab to ${appleString(title)}`,
        "  return id of front window",
        "end tell",
      ].join("\n"),
    );
    const windowId = Number(id.trim());
    if (Number.isInteger(windowId)) this.windows.set(task.id, windowId);
  }

  /** Called when a task's run ends. Optionally closes the window later. */
  taskFinished(taskId: string): void {
    const windowId = this.windows.get(taskId);
    if (windowId === undefined || this.autocloseSeconds === 0) return;
    setTimeout(() => {
      this.windows.delete(taskId);
      void osascript(`tell application "Terminal" to close window id ${windowId}`).catch(() => undefined);
    }, this.autocloseSeconds * 1000);
  }

  private async windowExists(id: number): Promise<boolean> {
    try {
      return (await osascript(`tell application "Terminal" to exists window id ${id}`)).trim() === "true";
    } catch {
      return false;
    }
  }
}

function osascript(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-e", script], (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** A double-quoted AppleScript string literal. */
function appleString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** A single-quoted shell word (safe for any characters). */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
