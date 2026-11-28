// notifier.ts: phone notifications, behind an interface (PRD section 6).
//
// Phase 1 (free Apple account) uses ntfy: the server POSTs to a private topic
// and the ntfy iOS app shows the alert. Phase 2 swaps in APNs by writing a
// second class that implements the same `Notifier` interface; nothing that
// *sends* notifications has to change.

export interface Notification {
  title: string; // "Claude · Hope Drone"
  body: string; // short summary only; never code (PRD 9)
  taskId: string; // becomes the deep link agentchat://task/<id>
  kind: "done" | "needs_you" | "error" | "conflict";
}

export interface Notifier {
  send(notification: Notification): Promise<void>;
}

/** Used when NTFY_TOPIC isn't set: notifications are just logged. */
export class NoopNotifier implements Notifier {
  async send(n: Notification): Promise<void> {
    console.log(`[notify] (ntfy off) ${n.title}: ${n.body}`);
  }
}

// ntfy shows emoji "tags" in front of the title.
const TAGS: Record<Notification["kind"], string> = {
  done: "white_check_mark",
  needs_you: "raised_hand",
  error: "x",
  conflict: "warning",
};

export class NtfyNotifier implements Notifier {
  constructor(
    private readonly url: string,
    private readonly topic: string,
  ) {}

  async send(n: Notification): Promise<void> {
    try {
      // ntfy's simple publish API: POST the body to /<topic>; options are
      // headers. "Click" is the URL opened when you tap the notification.
      const res = await fetch(`${this.url}/${encodeURIComponent(this.topic)}`, {
        method: "POST",
        body: n.body.slice(0, 300),
        headers: {
          Title: encodeHeader(n.title),
          Tags: TAGS[n.kind],
          Click: `agentchat://task/${n.taskId}`,
          Priority: n.kind === "needs_you" || n.kind === "conflict" ? "high" : "default",
        },
      });
      if (!res.ok) console.warn(`[notify] ntfy responded ${res.status}`);
    } catch (err) {
      // A failed notification must never break a task.
      console.warn(`[notify] ntfy failed: ${(err as Error).message}`);
    }
  }
}

/** HTTP headers must be plain ASCII; replace anything else (emoji, "·"). */
function encodeHeader(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, "-");
}
