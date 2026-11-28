// auth.ts: the single bearer token that guards the whole API (PRD section 9).
//
// There's one user (me), so there are no accounts or logins: the iOS app
// stores one long random token in the Keychain and sends it on every request
// as `Authorization: Bearer <token>`. These agents can run code on my
// machine, so a request without the right token must never reach a route.

import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/**
 * Hono middleware: a function that runs before the route handler. It either
 * calls `next()` to let the request through, or returns a response itself
 * to stop it (here, a 401).
 */
export function requireBearerToken(expectedToken: string): MiddlewareHandler {
  // Hash once up front; see tokensMatch for why we compare hashes.
  const expectedHash = sha256(expectedToken);

  return async (c, next) => {
    const header = c.req.header("Authorization") ?? "";
    // "Bearer abc123" → "abc123". Anything else (missing header, "Basic ...")
    // leaves `presented` empty, which never matches.
    const match = /^Bearer\s+(.+)$/i.exec(header);
    // WebSocket clients can't always set headers, so /ws alone also accepts
    // ?token=. Only there: query strings end up in logs more easily.
    const fromQuery = c.req.path === "/ws" ? c.req.query("token") : undefined;
    const presented = match?.[1]?.trim() ?? fromQuery?.trim() ?? "";

    if (!presented || !tokensMatch(presented, expectedHash)) {
      // WWW-Authenticate is the standard header telling clients which auth
      // scheme to use. Same body for "missing" and "wrong" on purpose, so a
      // caller learns nothing about why it failed.
      c.header("WWW-Authenticate", 'Bearer realm="agentchat"');
      return c.json({ error: "unauthorized" }, 401);
    }

    await next();
  };
}

/**
 * Constant-time comparison. A plain `===` stops at the first wrong character,
 * so in theory an attacker could time responses to guess the token one
 * character at a time. timingSafeEqual always checks every byte. It requires
 * equal-length inputs, so we compare SHA-256 hashes (always 32 bytes) instead
 * of the raw strings, which also avoids leaking the token's length.
 */
function tokensMatch(presented: string, expectedHash: Buffer): boolean {
  return timingSafeEqual(sha256(presented), expectedHash);
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}
