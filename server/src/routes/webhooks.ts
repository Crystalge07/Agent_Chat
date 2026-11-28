// routes/webhooks.ts: POST /webhooks/github (VM mode).
//
// This route is NOT behind the bearer token (GitHub can't send it). Instead,
// GitHub signs each delivery with the webhook secret: header
// X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(secret, raw body). We
// recompute it and reject anything that doesn't match.

import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { PrWatcher } from "../tasks/prWatcher.js";

export function webhookRoutes(secret: string | null, watcher: PrWatcher | null): Hono {
  const routes = new Hono();

  routes.post("/github", async (c) => {
    if (!secret || !watcher) return c.json({ error: "webhooks_disabled" }, 404);

    // The signature covers the exact bytes, so read the raw text, not parsed JSON.
    const raw = await c.req.text();
    const expected = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    const given = c.req.header("X-Hub-Signature-256") ?? "";
    const ok = given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) return c.json({ error: "bad_signature" }, 401);

    const event = c.req.header("X-GitHub-Event");
    const payload = JSON.parse(raw) as { repository?: { full_name?: string } };
    const repoId = payload.repository?.full_name ? watcher.repoIdForFullName(payload.repository.full_name) : null;

    if (repoId && (event === "pull_request" || event === "push")) {
      // GitHub needs a few seconds to recompute `mergeable` after a push, so
      // check a little later. Respond right away either way.
      setTimeout(() => void watcher.checkRepo(repoId), 5000);
    }
    return c.json({ ok: true });
  });

  return routes;
}
