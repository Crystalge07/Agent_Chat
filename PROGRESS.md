# PROGRESS.md

Claude Code updates this at the end of every milestone. It's how each new session knows where we left off.

## Current milestone
M0–M7 code written in one pass (2026-11-28). Server tested with fake agents; iOS typechecked, not yet run on device. Next: real end-to-end test on the sandbox repo, then M8.

## Milestones
- [x] M0: Server skeleton (code + fake-agent tests; needs a real run)
- [x] M1: Claude runs a task (server only) (code + fake-agent tests; needs a real run)
- [x] M2: iOS chat app (basic) (code done, needs real-device test)
- [x] M3: Auto PR + diff + Merge / Reject (code + fake-agent tests; needs a real run)
- [x] M4: Conversation + notifications + demo mode terminals (code + fake-agent tests; needs a real run)
- [x] M5: More agents + parallel runs (code + fake-agent tests; needs a real run)
- [x] M6: PR lifecycle + conflicts (code + fake-agent tests; needs a real run)
- [~] M7: iOS-native polish: Siri intents, widget, Live Activity code done; screenshots + demo video still to do
- [ ] M8: VM mode + paid Apple account (later)

## Log
<!-- newest first: date · milestone · what got done · how to test · known issues -->
- **2026-11-28 · Add repos from the app**: GET /github/repos, GET /local-repos, POST /repos ({github} | {url} | {path}), DELETE /repos/:id. Clones to ~/agentchat-repos with live progress over WS (`repo.clone.progress`), reuses existing local copies, detects the default branch. iOS: "New Conversation" sheet (search, GitHub, On this Mac, Paste URL, clone progress), swipe to delete with confirmation, empty state. Tests: 44 server tests pass; xcodebuild iOS build clean. Verified for real: listed 51 GitHub repos, reused ~/Downloads/agentchat-sandbox, cloned octocat/Hello-World with progress.
- **2026-11-28 · iOS swipe-to-reply**: swipe right on a bubble in a repo chat → "Replying to…" bar above the composer; sending goes to that bubble's task (`POST /tasks/:id/messages`, same worktree/PR/Terminal window) instead of starting a new task. Disabled for merged/rejected tasks. VoiceOver: "Reply" action. Simulator build: succeeded, 0 warnings. Not yet tried on a device. The sent message doesn't show a quoted bubble (would need server-side reply metadata).
- **2026-11-28 · Xcode setup**: template files removed; Info.plist keys added (build settings + `ios/AgentChat/AgentChat-Info.plist` for URL scheme/ATS); data types marked `nonisolated` for the project's MainActor default. `xcodebuild` simulator build: succeeded, 0 warnings. Widget extension not added yet.
- **2026-11-28 · M0–M7 (one pass, per your request)**
  - Server: config, SQLite migrations, bearer auth, all PRD endpoints, WebSocket hub, task manager (worktrees, per-task + global queues, questions, stop, restart recovery), Claude (Agent SDK) / Cursor / Codex adapters, commit → rebase → push → PR, merge/reject/fix-conflicts, PR poller + signed webhooks, overlap warnings, ntfy, task logs + `npm run watch`, demo Terminal windows.
  - iOS: settings (Keychain), conversation list, chat with bubbles/task cards/result cards/typing indicator/@mention chips, task detail + Activity log, Review Changes diff sheet, deep links, App Intents, widget + Live Activity (widget extension source in `ios/widget-source/`).
  - Tests: `cd server && npm test` → 24 passing (fake agents + real temp git repos). `npx tsc --noEmit` clean. Swift: typechecks with 0 errors/warnings (Swift 6, iOS 18.0 SDK).
  - Known issues / not verified: no real agent run yet (needs your Claude login + sandbox repo); GitHub PR/merge path untested against the real API; Cursor/Codex CLIs aren't installed here; Codex approval flag left at the CLI default (docs unclear); Cursor/Codex can't forward permission questions (headless mode rejects instead).

## Decisions
<!-- anything decided along the way that isn't in PRD.md, e.g. "squash merge by default" -->
- better-sqlite3 pinned to v12: v13 needs Node 22 (this Mac runs Node 20.10).
- Extra task statuses: `done` (agent finished, no file changes) and `stopped` (Stop tapped or server restarted).
- Agents end with a TITLE/SUMMARY/TESTS block; the server commits with TITLE and uses it as the PR title. Agents never commit or push; the server does (and only `agent/*` branches).
- Safe list (no prompt): file reads/edits inside the worktree, the repo's testCommand, read-only git/ls/cat/grep. Everything else → "Needs you" question. Claude loads only project settings (not ~/.claude) so personal allow rules can't bypass this.
- Cursor runs without `--force` (that flag auto-approves everything).
- Fix conflicts: the server starts the rebase, the agent resolves + `git rebase --continue`, the server finishes it if needed and force-pushes with lease.
- Repos: the DB is the source of truth; repos.json is an optional seed. Deleting a repo in the app is a soft delete (hidden; tasks, history and files stay) and a repo removed in the app doesn't come back from repos.json on restart. Conversation list is ordered by latest activity, like Messages.
- Git over HTTPS to github.com uses GITHUB_TOKEN via per-command GIT_CONFIG_* env (an extraheader): never written to .git/config, not visible in `ps`. SSH remotes are unaffected.
- Allowed clone URLs: https://, ssh://, git@host:…, file:/// (tests). `git clone --` so a URL can't be read as an option; ext:: and other transports are refused.
- Added deps beyond the PRD stack: `ws` (required by Hono's Node WebSocket support), dev: `typescript`, `tsx`, `@types/*`.
