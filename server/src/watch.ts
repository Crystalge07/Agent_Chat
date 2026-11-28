// watch.ts: `npm run watch -- <taskId>`. Prints a task like a live terminal
// session (PRD 4.11). Demo mode opens this in a Terminal window per task;
// you can also run it yourself to replay a finished task.
//
// It follows logs/<taskId>.log (written by taskLog.ts): it prints what's
// there, then keeps checking for new lines, like `tail -f`. It never talks
// to the agent, so closing the window can't stop anything.

import { existsSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";

const taskId = process.argv[2];
if (!taskId || !/^t_[a-z0-9]+$/.test(taskId)) {
  console.error("usage: npm run watch -- <taskId>   (e.g. t_8f3k2a)");
  process.exit(1);
}

const logsDir = path.resolve(process.cwd(), process.env.LOGS_DIR ?? "../logs");
const file = path.join(logsDir, `${taskId}.log`);

// ANSI escape codes: "\x1b[<n>m" switches terminal color/style.
const c = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
};
// One color per agent, so parallel windows are easy to tell apart.
const AGENT_COLOR: Record<string, string> = { claude: c.magenta, cursor: c.cyan, codex: c.green };

interface Entry {
  at: number;
  type: string;
  author?: string;
  agent?: string;
  text?: string;
  detail?: string;
  status?: string;
  stats?: string;
  prUrl?: string | null;
}

function render(e: Entry): string {
  const who = (agent = "agent") => `${AGENT_COLOR[agent] ?? c.blue}${c.bold}${agent}${c.reset}`;
  switch (e.type) {
    case "prompt":
      return `\n${c.bold}${c.blue}you ❯${c.reset} ${e.text}\n`;
    case "progress": {
      const isCommand = e.text?.startsWith("$ ");
      const line = isCommand ? `${c.bold}${e.text}${c.reset}` : `${c.dim}${e.text}${c.reset}`;
      const detail = e.detail
        ? "\n" + e.detail.split("\n").map((l) => `    ${l.startsWith("+") ? c.green : l.startsWith("-") ? c.red : ""}${l}${c.reset}`).join("\n")
        : "";
      return `${who(e.agent)} ${line}${detail}`;
    }
    case "question":
      return `\n${c.yellow}${c.bold}? waiting on you:${c.reset} ${c.yellow}${e.text}${c.reset}`;
    case "answer":
      return `${c.blue}${c.bold}you ❯${c.reset} ${e.text}\n`;
    case "result":
      return [
        "",
        `${c.green}${c.bold}✔ ${e.agent ?? "agent"} finished${c.reset}`,
        e.text ?? "",
        e.stats ? `${c.dim}${e.stats}${c.reset}` : "",
        e.prUrl ? `${c.blue}${e.prUrl}${c.reset}` : "",
        "",
      ]
        .filter((l) => l !== "")
        .join("\n");
    case "status":
      return `${c.dim}— ${e.status} —${c.reset}`;
    case "system":
      return `${c.yellow}! ${e.text}${c.reset}`;
    case "error":
      return `${c.red}${c.bold}✖ ${e.text}${c.reset}`;
    default:
      return "";
  }
}

let offset = 0;
let buffered = "";

/** Reads whatever was appended since last time and prints complete lines. */
function drain(): void {
  if (!existsSync(file)) return;
  const size = statSync(file).size;
  if (size <= offset) return;
  const fd = openSync(file, "r");
  const chunk = Buffer.alloc(size - offset);
  readSync(fd, chunk, 0, chunk.length, offset);
  offset = size;
  buffered += chunk.toString("utf8");
  const lines = buffered.split("\n");
  buffered = lines.pop() ?? ""; // keep a half-written last line for next time
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const out = render(JSON.parse(line) as Entry);
      if (out) console.log(out);
    } catch {
      // not JSON; ignore
    }
  }
}

console.log(`${c.dim}watching ${taskId} (view only; closing this window doesn't stop the agent)${c.reset}`);
if (!existsSync(file)) console.log(`${c.dim}waiting for ${file}…${c.reset}`);
drain();
// Polling every 300ms is simpler and more reliable across editors/filesystems than fs.watch.
setInterval(drain, 300);
