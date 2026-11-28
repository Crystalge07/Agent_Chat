// events.ts: the in-process event bus.
//
// The task manager doesn't know who is listening. It just announces "a
// message was created" or "a task changed". Today the listeners are the
// WebSocket hub (pushes to the phone) and the task log (feeds
// `npm run watch`). Decoupling them this way means adding a listener later
// (e.g. APNs) never touches the task code.

import { EventEmitter } from "node:events";
import type { Message, Task } from "./db/store.js";

/** Every event the server pushes to the app over the WebSocket (PRD 7, API). */
export type ServerEvent =
  | { type: "message.created"; data: Message }
  | { type: "task.updated"; data: Task }
  // Live "what the agent is doing right now". Not stored as a chat bubble;
  // the app shows it under the typing indicator.
  | { type: "task.progress"; data: { taskId: string; repoId: string; agent: string; text: string; at: number } }
  // Live `git clone` progress for the "New Conversation" sheet. `cloneId` is
  // chosen by the app when it calls POST /repos, so it knows which bar to move.
  | { type: "repo.clone.progress"; data: { cloneId: string; phase: string; percent: number } }
  // A repo was added or removed: the conversation list should refresh.
  | { type: "repos.changed"; data: { at: number } };

class EventBus {
  // EventEmitter warns past 10 listeners (a leak heuristic). Each open
  // WebSocket adds one, so raise the limit.
  private emitter = new EventEmitter().setMaxListeners(100);

  publish(event: ServerEvent): void {
    this.emitter.emit("event", event);
  }

  /** Returns an unsubscribe function, so callers can clean up on disconnect. */
  subscribe(listener: (event: ServerEvent) => void): () => void {
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }
}

export const bus = new EventBus();
