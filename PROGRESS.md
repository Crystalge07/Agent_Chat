# PROGRESS.md

Claude Code updates this at the end of every milestone. It's how each new session knows where we left off.

## Current milestone
M0–M7 built (2026-11-28), plus the Mac menu-bar app and add-repos-from-the-app. Server: 68 tests (fake agents + one real Claude run); iOS: simulator build clean + 31 logic tests; Mac app: 25 tests. Not yet: full end-to-end on a real iPhone, screenshots + demo video (M7). Then M8.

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
- **2026-11-28 · Docs for the hackathon**: README rewritten (pitch, how it works, features, guardrails, setup for server / Mac / iPhone, tests, stack, layout, status). Slide-deck handoff for Claude Design written as a Claude Doc (brief, pitch, flow diagram, features, stack, colors + assets, 12-slide outline, demo script, stats). No code changes.
- **2026-11-28 · Review fixes (3 batches)**: design + code review findings fixed.
  - Security: agents no longer get AUTH_TOKEN / GITHUB_TOKEN / webhook secret / ntfy topic; Claude's Bash runs in the OS sandbox (writes limited to the worktree, ~/.ssh, server/.env etc. unreadable, no opt-out); safe list closed (`git --output`, `rg --pre`, `git branch -D`…); "Allow" must be a plain yes; Claude loads no settings files (repo CLAUDE.md appended instead); new .env/key files never committed or diffed; worktrees default to ~/agentchat-worktrees; startup warnings for HOST=:: and worktrees inside this repo.
  - Task flow: Merge only from in_review and only if GitHub's head = the reviewed commit (sha passed to GitHub); Fix conflicts never commits mid-rebase or with markers; several questions per task queue up; MAX_TURNS + RUN_TIMEOUT_MINUTES; Stop/Reject can't race commit/push/PR.
  - Polish: overlap warnings while agents work; /diff after merge/reject → 409; conflicted → back to review when GitHub + worktree agree; conflict cause only names a merge that touched the file; default branch from GitHub / main / master before the checked-out branch; iOS reloads open chats and tasks whenever the socket reconnects.
  - Tests: 68 server tests pass (new: security, taskflow with a fake GitHub + real bare remote). iOS simulator build succeeds. Sandbox verified with one real Claude run: an approved write outside the worktree was blocked.
  - Needs you: in server/.env set WORKTREES_DIR=~/agentchat-worktrees (or delete the line), HOST=<Tailscale IP>, a real NTFY_TOPIC, and remove the stray token line. Existing tasks keep their old worktree paths.
  - Still open (can't be fixed in code here): Cursor/Codex can't forward permission questions (their CLIs reject instead); the widget extension target must be added in Xcode; "tests passing" is still the agent's own report.
- **2026-11-28 · One-tap Merge, PR step shown, no extra Mac windows**
  - Merge is one tap everywhere (result card, task screen, Review sheet): no second "Merge this PR?" alert. A double tap is ignored in the app, and the server runs one merge per task at a time (a second request gets the first one's result; `completeMerged` only posts once), so the chat can't show "Already merged" + "Merged PR #N" any more.
  - After the agent finishes, the chat shows "Opening a pull request…" (live step) while the server pushes and opens the PR, then the result card with View Diff | Merge.
  - Mac app: task log windows no longer open by themselves (the Terminal window from DEMO_TERMINALS already shows each run); click a task in Working now to open one. The toggle is gone.
  - Tests: 75 server tests pass (new: double merge, "Opening a pull request…"). Mac + iOS builds clean.
- **2026-11-28 · Chat answers + live "Working now"**
  - Questions get real answers: the prompt now tells agents to answer questions/summaries/explanations in full and only add the TITLE/SUMMARY/TESTS block when they changed files; when nothing changed, the server shows the whole final message (block stripped, `answerText`) instead of just SUMMARY. iOS renders markdown (bold, code, links, headings) in result bubbles and lets you select the text.
  - Mac app: new `GET /tasks/active` (all active tasks, even several in one repo) seeds the list; it reloads on every WebSocket (re)connect; rows show agent, repo, task and the live step (`task.progress`); oldest first; the menu-bar icon shows how many agents are working.
  - Verified live: "summarize this project" answered with bullets; two Claude tasks in the same repo both listed with live steps and removed when done. Tests: 70 server tests pass; Mac + iOS builds clean.
- **2026-11-28 · Mac menu-bar app** (`mac/AgentChatMac`, a Swift package, no dependencies): menu-bar icon that starts/stops/restarts `npm run dev` (via a login shell so nvm's Node is used), detects a server started in Terminal via /health, lists agents working now (from /repos + /ws), opens a native live log window per task when a run starts (reads logs/<taskId>.log, like `npm run watch`; can be turned off), Server Log window, and "Connect iPhone…" with a QR code (blurred until you click Show code) for `agentchat://pair?url=…&token=…`. iOS: handles pair links with a confirm alert, then saves URL + token (Keychain) and reconnects. `swift build` clean; launches without crashing; iOS simulator build clean. Not yet tried: scanning the QR on a real phone, a real task window during an agent run.
  - `mac/build-app.sh` packages it as /Applications/AgentChat.app (menu-bar only, iPhone app's icon, ad-hoc signed). Installed and launched OK.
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
- Claude runs with settingSources: [] and the SDK sandbox (failIfUnavailable, no unsandboxed escape). The sandbox may write only the worktree plus .git objects, the worktree's private git dir and agent/* refs; never .git/config or hooks.
- Approval replies are exact-match ("allow", "yes", "ok", "go ahead"…). Anything else is a deny with my text passed to the agent.
- Runaway guards: MAX_TURNS (default 200, Claude only) and RUN_TIMEOUT_MINUTES (default 60, all agents, waiting on me excluded). A timeout is an error, not "stopped".
- Added deps beyond the PRD stack: `ws` (required by Hono's Node WebSocket support), dev: `typescript`, `tsx`, `@types/*`.
