# CLAUDE.md

Claude Code reads this file automatically at the start of every session in this repo.

## What this is
AgentChat: an iMessage-style iOS app for texting my coding agents (Claude Code, Cursor, Codex). Each repo is a conversation, each agent is a participant, and each task ends up as a PR.
- `server/`: TypeScript backend. Runs the agents in git worktrees, opens PRs, streams events to the app.
- `ios/`: SwiftUI app (the remote control). The Xcode project lives in `ios/AgentChat.xcodeproj`, created by me in Xcode.

## Source of truth
- **`PRD.md`**: what to build, the flows, the API, the data model, the milestones. Read it before any feature work.
- **`DESIGN.md`**: how the app looks (clean iMessage, light + dark). Read it before any UI work.
- **`ios/AgentChat/Theme.swift`**: every custom color and size. Use it; never hardcode hex colors in views.
- **`design/mockups/*.dc.html`**: the mockup screens as HTML, a **layout reference only** (they don't run outside the design tool). Read them for structure, spacing and copy; build the real thing in SwiftUI.
- **`PROGRESS.md`**: which milestone we're on and what's done. Update it at the end of every milestone.

## How we work
- **One milestone at a time** (PRD section 10). Finish it, update `PROGRESS.md`, tell me exactly how to test it (curl commands for the server, Xcode steps for the app), then **stop and wait for me**.
- **Laptop mode first:** server + agents on my Mac, phone on the same Wi-Fi or Tailscale, free Apple developer account (no APNs, no TestFlight yet).
- Before starting a milestone, give me a short plan (files you'll add or change) and wait for my OK.
- **Ask before adding any dependency** not listed in the PRD stack.
- **Check current docs** for the Claude Agent SDK, Cursor CLI, Codex CLI, discord/GitHub APIs etc. instead of guessing flags or APIs.
- Never commit secrets. Keep `server/.env.example` up to date when config changes.
- Never generate or edit `.xcodeproj` / `.pbxproj` files by hand. Add Swift files and tell me which to add to the target.

## Code style (important to me)
- **Lots of inline comments explaining *why***, written as if the reader hasn't seen the PRD. That's how I learn from the code.
- Clear and intentional beats clever or "optimal." Small functions with obvious names.
- Explain any non-obvious Swift / SwiftUI or TypeScript pattern in a comment the first time it appears.
- TypeScript: strict mode, ESM, async/await, no `any` unless commented why.
- Swift: SwiftUI + `@Observable`, async/await, system colors/fonts first, `Theme` for the rest.

## Guardrails (from PRD section 9)
- Agents only ever work inside their task's worktree, never the main checkout.
- The server only pushes `agent/*` branches. Nothing is ever pushed to `main`; only my Merge tap merges a PR.
- Agent questions and permission requests are forwarded to me, never auto-approved.

## Handy commands (fill in as they're created)
- Server dev: `cd server && npm run dev`
- Server tests: `cd server && npm test`
- iOS logic tests (models + API client, no Xcode needed): `cd ios && swift test`
- Mac app tests: `cd mac/AgentChatMac && swift test`
- Watch a task live: `cd server && npm run watch -- <taskId>`
- Mac menu-bar app: `./mac/build-app.sh` builds + installs /Applications/AgentChat.app (rerun after Mac code changes); `cd mac/AgentChatMac && swift run` for quick dev runs

## Git attribution
- Never add `Co-Authored-By: Claude`, "Generated with Claude Code", or any Claude/Anthropic attribution to commits or PRs. I am the only author. (`.claude/settings.json` disables it and `.githooks/commit-msg` strips it; run `git config core.hooksPath .githooks` after a fresh clone.)
