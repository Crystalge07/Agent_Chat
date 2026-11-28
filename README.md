# AgentChat

**Text your coding agents like a group chat.** Each repo is a conversation, Claude, Cursor and Codex are the participants, and every task ends up as a PR you review and merge from your phone.

<p align="left">
  <img src="ios/design/app-icon.svg" width="96" alt="AgentChat app icon">
</p>

You think of a fix while you're away from your laptop. With AgentChat you open a chat, type `@Claude fix the takeoff altitude bug in flight.py`, and put your phone away. The agent works in its own git worktree on your Mac, the server opens a GitHub PR when it's done, and you get a result card with a summary, a native diff and a **Merge** button. Nothing reaches `main` until you tap it.

It's also just a chat: ask `@Claude give me a summary of this repo` or `@Claude how does auth work here?` and you get the answer as a normal reply. Nothing is changed and no PR is opened.

Built as a hackathon project.

---

## How it works

```
 iPhone app ──REST + WebSocket──▶ Server on your Mac ──▶ Claude / Cursor / Codex
 (the remote control)             (Node + TypeScript)       each in its own git worktree
        ▲                                │
        │   result card, diff, Merge     ▼
        └────────────────────────── GitHub PR (auto-opened)
```

1. **You text it.** `@Claude …`, `@Cursor …` or `@Codex …` in a repo's conversation (no mention = the repo's default agent).
2. **The server routes it.** It creates a task, a worktree and an `agent/<agent>/<task>` branch, and starts the agent. Up to 3 runs at once; the rest queue.
3. **The agent works.** Progress streams into the chat. If it needs a permission it doesn't have, it asks you ("Needs you") and waits.
4. **It answers, or the PR opens itself.** A question gets a full chat reply. If files changed, the server commits, rebases onto the latest `main`, pushes and opens the PR with the agent's title and summary. The chat shows "Opening a pull request…" while that happens.
5. **You review on your phone.** View Diff for a native diff, then **Merge** (one tap), **Reject**, or **Keep going** (a follow-up that updates the same PR).

If another merge later breaks an open PR, the task is flagged "Conflicts with main" and **Fix conflicts** sends the same agent back in.

## Features

**iPhone app (SwiftUI)**
- Messages-style conversation list with a status dot per repo: Running, Needs you, Ready for review, Conflicts with main
- Chat with `@mention` agent chips, task cards, result cards, typing indicator
- Ask questions and get real answers (markdown rendered: bold, code, links, headings)
- Review Changes: native per-file diff with line numbers; one-tap Merge PR / Keep Going / Reject
- Swipe a bubble to reply inside that task (same worktree, same PR)
- Add repos from your GitHub account, folders on your Mac, or a clone URL
- Siri / App Intents, home-screen widget and Live Activity (code written; the widget target still has to be added in Xcode)
- Pairs with the Mac by scanning a QR code; token stored in the Keychain

**Server (TypeScript)**
- One git worktree + branch per task, so agents work in parallel without touching each other's files
- Hand-offs: `@Cursor review what Claude did and add tests` works in the same worktree ("Queued behind Claude" if busy)
- Auto PR, conflict detection by polling GitHub, Fix conflicts, overlap warnings when two tasks edit the same file
- Push alerts through [ntfy](https://ntfy.sh) with a deep link into the task
- Every task logged to `logs/<taskId>.log`; watch one live with `npm run watch -- <taskId>`

**Mac menu-bar app**
- A normal app in /Applications: opening it shows a window (and a menu-bar icon that counts working agents)
- Start / stop / restart the server, and read its log. Stop and Restart also work on a server you started with `npm run dev` in Terminal (Restart hands it over to the app). The app runs the server as a single process without live-reload; use `npm run dev` in Terminal when you're editing server code
- "Working now": every running task with its agent, repo, task and what it's doing this second, updated live
- "Connect iPhone…" shows a QR code that fills in the server URL and token on the phone
- Demo mode (`DEMO_TERMINALS=true`): a real Terminal window per task, streaming the agent's steps

## Guardrails

These agents run real code, so:
- **Nothing is pushed to `main`.** The server only pushes `agent/*` branches. Only your Merge tap merges, and only if GitHub's head still matches the commit you reviewed.
- **Agents stay in their worktree.** Claude's shell commands run in the OS sandbox; writes outside the worktree are blocked.
- **Agents never see secrets.** The auth token, GitHub token and webhook secret are stripped from their environment; new `.env` / key files are never committed.
- **Risky steps ask you first.** Reading, editing and running the repo's tests are allowed; anything else becomes a "Needs you" question, and only a plain "yes" approves it.
- **Runaway limits:** `MAX_TURNS` and `RUN_TIMEOUT_MINUTES`.
- Bearer token on every request and the WebSocket. `HOST=::` (the default) listens on every network, which you need on a phone hotspot; on Tailscale, set `HOST` to your Tailscale IP to listen only there.

## Getting started

### Requirements
- macOS 14+, Node 20.6+, Xcode (Swift 6) for the iPhone app
- At least one agent logged in on the Mac: [Claude Code](https://code.claude.com/docs) (`claude setup-token`), and optionally the Cursor CLI (`agent`) and Codex CLI (`codex`)
- A GitHub fine-grained token with Contents + Pull requests read/write on the repos you'll use
- Phone and Mac on the same network (Wi-Fi or a phone hotspot), or both on [Tailscale](https://tailscale.com)

### 1. Server
```bash
git config core.hooksPath .githooks          # strips AI attribution from commit messages
cd server
npm install
cp .env.example .env                         # fill in AUTH_TOKEN, GITHUB_TOKEN, NTFY_TOPIC, HOST…
cp repos.example.json repos.json             # optional: you can also add repos from the app
npm run dev
```
Check it: `curl -H "Authorization: Bearer $AUTH_TOKEN" http://localhost:3000/repos`

### 2. Mac menu-bar app (optional, recommended)
```bash
./mac/build-app.sh        # builds and installs /Applications/AgentChat.app
```
Open it from Spotlight and click **Start Server** (no Terminal needed). It also shows the QR code for pairing. Rerun the script after changing the Mac app's code.

### 3. iPhone app
Open `ios/AgentChat/AgentChat.xcodeproj` in Xcode, pick your iPhone, and Run (a free Apple developer account works; reinstall every 7 days). Then scan the QR code from the Mac app with the iPhone Camera, or enter the server URL and token in Settings. Pick the `.local` address in the pairing window: it keeps working when you switch networks.

## Tests

| What | Command | Count |
|---|---|---|
| Server (fake agents + real temp git repos) | `cd server && npm test` | 75 |
| iPhone models + API client (no Xcode needed) | `cd ios && swift test` | 30 |
| Mac app | `cd mac/AgentChatMac && swift test` | 26 |

## Tech stack
- **iPhone:** Swift, SwiftUI, `@Observable`, async/await, URLSession + WebSocket, Keychain, App Intents, WidgetKit, ActivityKit. No third-party packages.
- **Server:** TypeScript (strict, ESM), Node 20, [Hono](https://hono.dev), better-sqlite3, Octokit, Claude Agent SDK; Cursor and Codex CLIs as child processes.
- **Mac:** Swift package, SwiftUI + `MenuBarExtra`, no dependencies.

## Repo layout
| Path | What it is |
|---|---|
| `server/` | Backend: API + WebSocket, task manager, agent adapters, git/GitHub, notifier, SQLite |
| `ios/AgentChat/` | The iPhone app (Xcode project) |
| `ios/AgentChatLogicTests/`, `ios/Package.swift` | Terminal-runnable tests for the app's models and API client |
| `ios/widget-source/` | Widget + Live Activity source (add a widget extension target in Xcode) |
| `mac/` | Menu-bar app (Swift package) and `build-app.sh` |

## Status and what's next
Working: everything above, tested with fake agents plus real Claude runs (code changes → PR → merge, questions, several tasks at once). Known gaps: Cursor and Codex can't forward permission questions (their CLIs reject instead of asking); the widget target isn't in the Xcode project yet.

Next: an always-on cloud VM so it works with the laptop closed, real push via APNs with Merge right from the notification, and TestFlight.
