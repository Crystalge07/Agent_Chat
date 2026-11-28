# PRD: AgentChat for iOS (working name)

> An iMessage-style iOS app for texting my coding agents. Each repo is a conversation, each agent (Claude, Cursor, Codex) is a participant I can @mention, and each task shows up as a card I can tap into. The agents run on a cloud server, so I can kick off real coding work from my phone with my laptop closed.

---

## 1. Overview

### Problem
When I'm away from my laptop and remember something I need to do on a project, there's no good way to start my coding agents, check what they're doing, or tell them how to continue. Existing remote tools only handle one agent and one session at a time, and reading code changes on a phone is painful.

### Solution
Two parts:
1. **iOS app (SwiftUI).** A chat app that looks and feels like iMessage. Repo = conversation, agents = participants, @mention autocomplete, task cards, native diff viewer, Merge / Reject / Keep going.
2. **Backend server (TypeScript, on a cloud VM).** Receives messages from the app, runs Claude Code / Cursor / Codex in isolated git worktrees on the VM, streams progress back to the app, and handles commits/PRs.

The phone is the remote control. All the actual coding happens on the server.

### Who it's for
Me (single user). Also built as a polished portfolio project.

---

## 2. Goals and non-goals

### Goals
1. Start a real coding task on any repo from my phone in under 30 seconds
2. @mention a specific agent per message; agents see the task's history and can hand off to each other
3. Get notified when an agent finishes, gets stuck, or needs me
4. Read the code changes in a clean native diff viewer
5. When an agent finishes, a PR opens automatically. I review once in the app, then Merge, Reject (close PR + discard), or Keep going (follow-up that updates the same PR).
6. See the status of every repo at a glance

### Non-goals (v1)
- Multi-user / teams (single user, single auth token)
- Android / web client
- Running agents on my laptop
- Auto-merging to main. Nothing merges until I tap Merge.
- Phone-call voice mode (Siri / App Intents covers voice for now)

---

## 3. Core concepts

| Concept | In the app | On the server |
|---|---|---|
| Repo | A conversation in the list (like a contact) | `repos` row: name, path on VM, git remote |
| Agent | A chat participant with name + avatar (Claude, Cursor, Codex) | An `AgentAdapter` implementation |
| Message | A chat bubble (mine, or an agent's) | `messages` row |
| Task | A card inside the conversation; tap to open its own detail view (like a thread) | `tasks` row: branch, worktree, status, active agent |
| Agent session | Hidden; follow-ups keep the agent's context | `sessions` row with the agent's own session id for resuming |

**Key rule:** every task runs in its own **git worktree** on its own branch (`agent/<agent>/<short-task-id>`). Agents never touch the main checkout or each other's work.

---

## 4. User flows

### 4.1 Conversation list (home screen)
- One row per repo: repo name, avatar/icon, last message preview, timestamp
- Status dot: grey = idle, blue = running, orange = waiting on me, green = ready for review, red = error
- Pull to refresh; live updates over WebSocket while the app is open

### 4.2 Start a task
1. Open "Hope Drone", type `@Claude fix the takeoff altitude bug in flight.py`
   - Typing `@` shows an autocomplete list of agents with avatars
   - No @mention → goes to the repo's default agent (Claude)
2. My bubble appears; a **task card** appears below it: "Fix takeoff altitude bug · Claude · Running"
3. Server creates the worktree + branch and starts the agent
4. The agent's progress streams into the task (throttled: at most one update every ~15–20s, or on meaningful events like "running tests")
5. When done, the server commits, rebases onto the latest `main`, pushes, and **opens a PR automatically** (see 4.7)
6. The agent posts a **result bubble**:
   - 2–4 line summary
   - `✅ tests passing · 3 files changed · +42 −7 · PR #12`
   - Buttons: **View diff** · **Merge** · **Reject** · **Keep going**
7. Notification fires (see section 6)

### 4.3 Task detail view
- Tapping a task card opens a thread-style view with just that task's messages, progress log (collapsible), and the action buttons
- Follow-ups typed here go to the same agent and **resume the same session**

### 4.4 Hand off to another agent
- In a task: `@Cursor review what Claude did and add tests`
- Cursor gets the task history (summarized if long) + the current diff, and works in the **same worktree**
- One agent at a time per worktree. If one is busy, the request is queued and the app shows "Queued behind Claude".

### 4.5 Agent needs input
- If the agent asks a question or needs a permission it doesn't have, it shows up as a bubble with an orange "Needs you" badge; the task becomes `waiting_on_user`
- My reply in that task goes back to the agent

### 4.6 Diff viewer
- Native SwiftUI screen: list of changed files with +/- counts, then per-file unified diff
- Monospaced, line numbers, green/red line backgrounds, horizontal scroll for long lines, works in light + dark mode
- Merge / Reject / Keep going pinned at the bottom (plus an "Open on GitHub" link)

### 4.7 PR-first review: one check, then Merge
I review exactly once. The PR already exists by the time I look.
- **Agent finishes** → server makes sure everything is committed (agent writes the message), **rebases the branch onto the latest default branch**, then:
  - clean rebase → pushes the branch and **opens a PR into `main` automatically** via GitHub API (title + body written by the agent: summary, files changed, test results). PR link goes into the result bubble. Task = `in_review`.
  - rebase conflicts → aborts the rebase, still pushes the branch + opens the PR (GitHub shows it as conflicting), task = `conflicted` (see 4.10)
- The in-app diff **is** the PR diff (`main...branch`), so reviewing in the app and on GitHub show the same thing.
- **Merge** → confirmation alert → server checks the PR is still mergeable, merges it via GitHub API (squash by default), deletes the remote branch, cleans up the worktree, task = `merged`. Merging on GitHub directly works too; the server picks that up (4.10).
- **Keep going** → focuses the text field; my follow-up goes to the agent, its new commits are pushed to the **same branch, so the same PR updates**. Task goes `running` → back to `in_review`.
- **Reject** → confirmation alert → server closes the PR, deletes the remote branch + worktree, task = `rejected`.

### 4.8 Stop
- Long-press a running task card → Stop. Also a "Stop all" in settings.

### 4.9 Running agents in parallel
- **Every task gets its own git worktree + branch**, created from the latest default branch when the task starts: `agent/<agent>/<task-id>`. So Claude, Cursor and Codex can work on the same repo at the same time without touching each other's files.
- Different repos are fully independent.
- **One agent per task at a time.** A second agent @mentioned in a busy task is queued and starts when the first finishes ("Queued behind Claude").
- **Global concurrency cap** (`MAX_CONCURRENT_RUNS`, default 3) so the machine and my usage limits don't get hammered. Extra tasks wait in a FIFO queue with status `queued` and show their position in the app.
- **Overlap warning:** when a task starts, and after each agent turn, the server compares the files this task changed against files changed by other active tasks in the same repo. If they overlap, the app shows a soft warning in both tasks: "Heads up: Codex is also editing flight.py in 'Add GPS tests'." It doesn't block anything.

### 4.10 PR flow + merge conflicts
Full lifecycle of a task:
```
queued → running ⇄ waiting_on_user
   → agent done: commit → rebase onto main → push → open PR automatically
        ├─ clean     → in_review → (Merge) → merged
        │                  └─ (Keep going) → running → same PR updates → in_review
        └─ conflicts → conflicted → (Fix conflicts) → running → in_review → …
   → (Reject, any time after the PR opens) → PR closed → rejected
```
- **Nothing is ever pushed to `main` directly.** Always branch → PR → I merge.
- **Conflict when the PR opens:** task shows "Conflicts with main" + the list of conflicting files, with a **Fix conflicts** button.
- **Fix conflicts:** server sends the same agent (resuming its session) a prompt like: "Rebase this branch onto the latest main. Resolve the conflicts in <files>, keeping both intents where possible. Rerun the tests. Explain what you changed." The agent force-pushes the rebased branch (only ever its own `agent/*` branch), the same PR updates, and I get "Ready for review" again with the updated diff.
- **A PR goes stale after something else merges:** a GitHub webhook (`pull_request` + `push` events), or a poll every few minutes if webhooks aren't reachable (e.g. running on my laptop), notices when `main` moves. For every open PR in that repo, the server checks GitHub's `mergeable` state. If one now conflicts, that task becomes `conflicted` and I get a notification with the same Fix conflicts option.
- **Who gets flagged:** never the PR that merged first. It's whichever open PR can no longer merge cleanly, and the fix goes to the agent that owns that task. The notification + chat bubble name the cause, e.g. "Conflicts with main after 'Fix takeoff bug' (Claude) merged · flight.py · [Fix conflicts] [View]".
- **Merged or closed on GitHub:** webhook/poll updates the task to `merged` / `rejected` and cleans up the worktree.
- **Tests failing after a fix:** the agent reports it; the task stays in review with a "Tests failing" status so I decide.

### 4.11 Demo mode: a live terminal window pops open per task
Agents run headless, so by default nothing is visible on the laptop. Demo mode makes each task visible in a real Terminal window.
- **Toggle:** `DEMO_TERMINALS=true` in `.env` (laptop mode on macOS only; ignored on the VM).
- **When a task starts (or resumes),** the server opens a new macOS Terminal window via `osascript` (`tell application "Terminal" to do script "…"`), titled like `hope-drone · Claude · Fix takeoff altitude bug`.
- **What runs in the window:** a small watcher command, `agentchat watch <taskId>`, that subscribes to that task's live events (WebSocket or the task's log file) and prints them like a terminal session:
  - my prompt at the top (`you ❯ @claude fix the takeoff altitude bug…`)
  - agent steps as they happen: files read, edits (with a short colored inline diff), commands run (`$ pytest -q`) and their output streamed live
  - questions the agent asks me, highlighted (`? waiting on you: …`) and then my answer from the phone when it arrives
  - the result at the end: summary, `3 files +42 −7`, PR link
  - colors via ANSI codes; one color per agent
- **One window per task.** Parallel tasks = parallel windows. A follow-up or Fix conflicts on the same task reuses that task's window if it's still open, otherwise opens a new one.
- **When the task finishes,** the window stays open showing the result (option `DEMO_TERMINAL_AUTOCLOSE_SECONDS` to close it automatically).
- **The window is view-only.** Closing it never stops the agent; control stays on the phone.
- Every task also writes the same stream to `logs/<taskId>.log`, so `agentchat watch` can replay a finished task and it's useful for debugging even without demo mode.

---

## 5. iOS-native features (phase 3+)

- **Siri / App Intents:** "Tell Claude to fix the takeoff bug in Hope Drone", "What's the status of my agents?" (App Intents with repo + agent parameters)
- **Widgets:** home/lock screen widget showing each repo's status dot + current task
- **Live Activities / Dynamic Island:** "Claude · running tests · 4m" while a task runs (updates while the app is active at first; remote updates via APNs once on the paid developer account)
- **Interactive notifications:** Merge / View diff right from the notification (needs APNs → paid account)

---

## 6. Notifications plan

- **Phase 1 (free Apple account):** the server sends alerts through **ntfy** (ntfy.sh or self-hosted, with a private topic name). Each alert contains a deep link `agentchat://task/<taskId>` that opens the task in the app.
- **Phase 2 (paid Apple Developer Program):** real push via **APNs**: interactive notifications, remote Live Activity updates, TestFlight distribution.
- Notify on: task done, task waiting on me, task error. Not on every progress update.

---

## 7. Architecture

```
iPhone: SwiftUI app
  ├── REST (URLSession) for actions
  ├── WebSocket (URLSessionWebSocketTask) for live updates while open
  └── Deep links: agentchat://task/<id>
          │
          │  over Tailscale (private network) or HTTPS
          ▼
My laptop (dev + demos) OR a cloud VM (always-on): Backend (Node + TypeScript)
  ├── HTTP API + WebSocket hub (Hono)
  ├── Auth: single bearer token
  ├── Router: repo + @mention → agent; task → session
  ├── Task manager: worktrees, per-task lock, global run queue (MAX_CONCURRENT_RUNS), status machine
  ├── Overlap checker: files changed per active task, warns on overlap
  ├── PR watcher: GitHub webhook receiver + fallback poller, mergeable checks
  ├── Agent adapters (common interface)
  │     ├── ClaudeAdapter → @anthropic-ai/claude-agent-sdk
  │     ├── CursorAdapter → spawn Cursor CLI agent (headless)
  │     └── CodexAdapter  → spawn Codex CLI (non-interactive)
  ├── Git service: worktree, diff (structured JSON for the app), commit, push
  ├── GitHub service: open PR (Octokit)
  ├── Notifier: ntfy now, APNs later (same interface)
  └── SQLite (better-sqlite3)
Runs under pm2 or systemd. Claude Code / Cursor / Codex logged in on that machine.
```

### Where the server runs
The server is the same code either way; only `config` changes.
- **Laptop mode (build first; used for demos):** server + agents run on my Mac. The phone connects over the same Wi-Fi (`http://<laptop-local-ip>:3000`) or Tailscale. Keep the Mac awake (`caffeinate -d`). GitHub webhooks can't reach the laptop, so the PR watcher uses polling.
- **VM mode (later):** same server on a small cloud VM, so it works with the laptop closed. Webhooks can be used here.

### Free vs paid Apple account
- **Free (v1):** app installed on my iPhone from Xcode. It's a real app with a home-screen icon, but it must be reinstalled from Xcode every 7 days. No APNs (use ntfy), no TestFlight.
- **Paid (later):** APNs, remote Live Activity updates, TestFlight.

### Networking / access
- **Recommended:** put the VM and my phone on **Tailscale** (free for personal use). The server only listens on the Tailscale interface, so it's never exposed to the public internet.
- Still require a bearer token on every request + the WebSocket handshake. Token stored in the iOS **Keychain**.

### Agent adapter interface (server)
```ts
interface AgentAdapter {
  name: "claude" | "cursor" | "codex";
  start(opts: { cwd: string; prompt: string; context?: string }): AgentRun;
  resume(opts: { cwd: string; sessionId: string; prompt: string }): AgentRun;
  stop(runId: string): Promise<void>;
}

type AgentEvent =
  | { type: "progress"; text: string }
  | { type: "question"; text: string }   // → waiting_on_user
  | { type: "done"; summary: string; sessionId?: string }
  | { type: "error"; message: string };
```

### API (v1)
```
GET    /repos                          list repos + status + last message
GET    /repos/:id/messages?before=     paginated chat history
POST   /repos/:id/messages             { text } → parses @mention, creates/continues task
GET    /tasks/active                   every running / queued / waiting task, all repos (Mac app "Working now")
GET    /tasks/:id                      task detail + messages + status
GET    /tasks/:id/diff                 structured diff: files[], hunks[], lines[] (type, old/new line numbers, text)
POST   /tasks/:id/reject
POST   /tasks/:id/merge                re-check mergeable, then merge the PR via GitHub API
POST   /tasks/:id/fix-conflicts        hand the conflict back to the agent
POST   /tasks/:id/stop
POST   /webhooks/github                pull_request + push events (VM mode)
POST   /tasks/:id/messages             { text } follow-up / handoff inside a task
WS     /ws                             server → app events:
                                       message.created, task.updated, task.progress
```
Return the diff as **structured JSON** so the app renders it natively (don't send raw HTML).

### Stack
**iOS**
- Swift 5.10+ / SwiftUI, iOS 17+
- `@Observable` view models, async/await
- URLSession for REST + `URLSessionWebSocketTask` for live updates
- Keychain for the token, AppStorage for the server URL
- No third-party dependencies in v1 unless clearly needed

**Server**
- TypeScript, Node 20+, ESM
- Hono (HTTP + WebSocket), better-sqlite3, Octokit
- `@anthropic-ai/claude-agent-sdk`; Cursor + Codex CLIs via child_process
- `.env` for secrets

### Repo layout
```
agentchat/
├── PRD.md
├── server/          # TypeScript backend
└── ios/             # Xcode project (created by me in Xcode, then filled in)
```

---

## 8. Data model (SQLite, server)

```sql
repos (
  id TEXT PRIMARY KEY,         -- "hope-drone"
  display_name TEXT,           -- "Hope Drone"
  path TEXT,                   -- main checkout on the VM
  remote TEXT,
  default_branch TEXT,
  default_agent TEXT           -- "claude"
)

tasks (
  id TEXT PRIMARY KEY,         -- "t_8f3k"
  repo_id TEXT,
  title TEXT,
  status TEXT,                 -- queued | running | waiting_on_user | in_review | conflicted | merged | rejected | error
  branch TEXT,
  base_sha TEXT,               -- main commit the branch was last based on
  worktree_path TEXT,
  active_agent TEXT,
  queue_position INTEGER,      -- null unless queued
  changed_files JSON,          -- for the overlap checker
  conflict_files JSON,         -- set when status = conflicted
  pr_number INTEGER,
  pr_url TEXT,
  created_at INTEGER,
  updated_at INTEGER
)

messages (
  id TEXT PRIMARY KEY,
  repo_id TEXT,
  task_id TEXT,                -- null for messages not tied to a task
  author TEXT,                 -- "me" | "claude" | "cursor" | "codex" | "system"
  kind TEXT,                   -- text | progress | question | result | pr_link | error
  text TEXT,
  meta JSON,                   -- e.g. { filesChanged, additions, deletions, testsPassed }
  created_at INTEGER
)

sessions (
  id INTEGER PRIMARY KEY,
  task_id TEXT,
  agent TEXT,
  agent_session_id TEXT,
  created_at INTEGER
)
```

---

## 9. Security (these agents can run code)

- Server reachable only over Tailscale; bearer token required on every request and WebSocket
- Token in the iOS Keychain, never hardcoded; `.env` never committed; `.env.example` kept updated
- Agents only run inside their task's worktree, never in the main checkout
- The server only pushes agents' own `agent/*` branches (force-push allowed only there, after rebases). Never pushes to the default branch; only my Merge tap merges a PR.
- Conservative agent permissions (edit files, run tests). Anything else is forwarded to me as a question instead of auto-approved.
- GitHub fine-grained token scoped only to registered repos
- ntfy topic name is long and random; notifications contain no code, only a short summary + deep link

---

## 10. Milestones

Build one at a time. Each one has to work end to end before moving on.

**M0: Server skeleton**
- TS project, config, SQLite migrations, bearer-token auth, `GET /repos` returning repos from config
- ✅ Done when: `curl` with the token returns my repos; without it → 401

**M1: Claude runs a task (server only)**
- `POST /repos/:id/messages` with `@Claude …` → task + worktree + branch → Claude Agent SDK run → progress + result saved as messages
- ✅ Done when: I can trigger a small real change on a test repo with curl and see the result message

**M2: iOS chat app (basic)**
- Settings screen: server URL + token (Keychain)
- Conversation list → chat view with bubbles (mine vs each agent's, with avatars) → send messages
- @mention autocomplete
- Task cards with status
- WebSocket live updates
- ✅ Done when: from my phone I can start a Claude task and watch it finish in the chat

**M3: Auto PR + diff + Merge / Reject**
- `GET /tasks/:id/diff` structured JSON
- Native diff viewer
- Agent done → commit, rebase, push, open PR automatically; diff shown in the app = PR diff
- Merge → squash-merge + cleanup, Reject → close PR + cleanup, Keep going → same PR updates
- ✅ Done when: phone message → PR opens on its own → I review once in the app → Merge, all without touching the laptop

**M4: Conversation + notifications**
- Task detail view, follow-ups resume the session
- Questions / permission asks → "Needs you" → my reply goes back
- ntfy notifications with `agentchat://` deep links
- Stop task
- Demo mode (4.11): per-task log stream, `agentchat watch <taskId>`, Terminal window pops open via `osascript` when a task starts
- ✅ Done when: I text "@Claude …" from my phone and a Terminal window opens on the laptop showing the agent working live, including its question to me and my answer

**M5: More agents + parallel runs**
- Cursor + Codex adapters, agent avatars, handoff with task context + current diff
- Per-task lock, global run queue with `MAX_CONCURRENT_RUNS`, queue position in the app
- Overlap warnings

**M6: PR lifecycle + conflicts**
- Rebase before the PR opens, `conflicted` state, Fix conflicts flow (same PR updates)
- Mergeable re-check right before Merge
- PR watcher: polling in laptop mode, webhooks in VM mode; stale PRs → `conflicted`; merged/closed on GitHub → task updated
- ✅ Done when: two agents edit the same file in parallel, I merge one, and the other gets flagged and fixed by its agent from my phone

**M7: iOS-native polish**
- App Intents / Siri, widgets, Live Activities (local updates)
- README with screenshots, architecture diagram, demo video

**M8: VM mode + paid Apple account (later)**
- Deploy the server to a VM, switch the PR watcher to webhooks
- APNs push + interactive notifications, remote Live Activity updates, TestFlight

---

## 11. Acceptance criteria (v1 = M0–M4)

- [ ] From my phone I can start a real coding task on any registered repo in under 30 seconds
- [ ] Each task runs in its own worktree + branch; the main checkout is never modified
- [ ] I get a notification when a task finishes, errors, or needs me, and tapping it opens that task
- [ ] I can read the full diff natively on my phone
- [ ] A PR opens automatically when the agent finishes; I review once and Merge; Reject closes the PR and leaves nothing behind
- [ ] Follow-ups keep the agent's context
- [ ] Requests without the token are rejected
- [ ] Restarting the server doesn't lose tasks or chat history
- [ ] Works fully in laptop mode with a free Apple account (phone on same Wi-Fi or Tailscale)

## 11b. Acceptance criteria (M5–M6)

- [ ] At least 3 tasks can run at once on one repo, each in its own worktree; extra tasks queue
- [ ] Nothing is ever pushed to the default branch; every change lands through a PR I merge
- [ ] The branch is rebased onto the latest main before the PR opens; conflicts show up as `conflicted` right away
- [ ] A PR that goes stale after another merge is flagged within a few minutes
- [ ] Fix conflicts hands the conflict back to the same agent and returns to review with a new diff

---

## 12. Open questions

- Progress update frequency: what feels informative vs spammy?
- Handoff context: full task history or a summary?
- Guardrails: max runtime / max turns per task before the agent stops and asks me?
- Should repos be added from the app (git URL → clone on VM) in v1, or config only?

---

## 13. Instructions for Claude Code

- **UI:** follow `DESIGN.md` (clean iMessage look, light + dark) and use `Theme.swift` for every custom color/size. Mockups: https://claude.ai/artifact/TcFexNmyGbgeNwyJJhaAXe (row 1).
- Read this whole PRD first, then **propose the folder structure for `server/` and `ios/` and wait for my OK** before writing code.
- **I'll create the Xcode project myself in Xcode** (iOS App, SwiftUI) inside `ios/`. Don't try to generate `.xcodeproj` files by hand. Add Swift files and tell me which ones to add to the target if needed.
- Build for **laptop mode first** (server + agents on my Mac, phone on the same Wi-Fi / Tailscale, free Apple account). VM mode comes later.
- Build **one milestone at a time**. At the end of each, stop, tell me exactly how to test it (curl commands for the server, steps in Xcode for the app), and wait for me.
- **Code style:** lots of inline comments explaining *why*, written as if the reader hasn't seen this PRD. Clear and intentional over clever. Explain any non-obvious Swift / SwiftUI patterns in comments.
- Keep agent-specific code behind `AgentAdapter` and notification code behind a `Notifier` interface, so adding agents or switching ntfy → APNs is easy.
- For the Claude Agent SDK, Cursor CLI and Codex CLI, **check the current docs** for exact APIs/flags instead of guessing.
- Never commit secrets. Ask me before adding any dependency not listed in the stack.
