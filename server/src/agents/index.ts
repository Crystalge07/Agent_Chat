// agents/index.ts: the registry of agent adapters, keyed by name.

import type { AgentName, Config } from "../config.js";
import { ClaudeAdapter } from "./claude.js";
import { CodexAdapter } from "./codex.js";
import { CursorAdapter } from "./cursor.js";
import type { AgentAdapter } from "./types.js";

export type AgentRegistry = Record<AgentName, AgentAdapter>;

export function createAgents(config: Config): AgentRegistry {
  return {
    claude: new ClaudeAdapter(config),
    cursor: new CursorAdapter(config),
    codex: new CodexAdapter(config),
  };
}

/**
 * Finds the first @mention of a known agent ("@Claude", "@cursor") anywhere
 * in the text. Returns the agent and the text with that mention removed
 * (the agent doesn't need to see its own name).
 */
export function parseMention(text: string): { agent: AgentName | null; prompt: string } {
  const match = /(^|\s)@(claude|cursor|codex)\b[,:]?/i.exec(text);
  if (!match) return { agent: null, prompt: text.trim() };
  const agent = match[2]!.toLowerCase() as AgentName;
  const prompt = (text.slice(0, match.index) + match[1] + text.slice(match.index + match[0].length)).replace(/\s+/g, " ").trim();
  return { agent, prompt };
}
