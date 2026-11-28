// ws.ts: the WebSocket hub at /ws (PRD API: server → app events).
//
// While the app is open it keeps one WebSocket connection; every event on
// the bus (message.created, task.updated, task.progress) is sent to it as
// JSON: { "type": "...", "data": { ... } }. REST stays the way the app
// *does* things; the socket is only for hearing about changes.
//
// Auth: the same bearer token, checked by the auth middleware before the
// upgrade happens (header, or ?token= for clients that can't set headers).

import { upgradeWebSocket } from "@hono/node-server";
import type { MiddlewareHandler } from "hono";
import { bus } from "./events.js";

export function websocketHandler(): MiddlewareHandler {
  // upgradeWebSocket turns a normal GET into a WebSocket. The callback runs
  // once per connection and returns that connection's event handlers.
  return upgradeWebSocket(() => {
    let unsubscribe: (() => void) | null = null;
    let ping: NodeJS.Timeout | null = null;
    return {
      onOpen(_event, ws) {
        unsubscribe = bus.subscribe((event) => ws.send(JSON.stringify(event)));
        ws.send(JSON.stringify({ type: "hello", data: { at: Date.now() } }));
        // A small heartbeat so phones/routers don't drop an idle connection.
        ping = setInterval(() => ws.send(JSON.stringify({ type: "ping", data: { at: Date.now() } })), 25_000);
      },
      onClose() {
        unsubscribe?.();
        if (ping) clearInterval(ping);
      },
    };
  });
}
