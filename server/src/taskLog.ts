// taskLog.ts: writes every task's event stream to logs/<taskId>.log.
//
// Why a file and not just the WebSocket? Two reasons (PRD 4.11):
//  1. `npm run watch -- <taskId>` (the demo-mode Terminal window) can follow
//     it with no auth and no network, and can replay a finished task.
//  2. It's a plain debugging record that survives restarts.
//
// Format: one JSON object per line ("JSON Lines"), easy to append and parse.

import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

export type LogEntry =
  | { type: "prompt"; author: string; text: string }
  | { type: "progress"; agent: string; text: string; detail?: string }
  | { type: "question"; agent: string; text: string }
  | { type: "answer"; text: string }
  | { type: "result"; agent: string; text: string; stats?: string; prUrl?: string | null }
  | { type: "status"; status: string }
  | { type: "system"; text: string }
  | { type: "error"; text: string };

export class TaskLog {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  pathFor(taskId: string): string {
    return path.join(this.dir, `${taskId}.log`);
  }

  write(taskId: string, entry: LogEntry): void {
    // Synchronous append: lines stay in order, and a crash right after can't
    // lose them. Log lines are tiny, so the cost is negligible.
    appendFileSync(this.pathFor(taskId), JSON.stringify({ at: Date.now(), ...entry }) + "\n");
  }
}
