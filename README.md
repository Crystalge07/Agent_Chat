# AgentChat

Text your coding agents like a group chat. Each repo is a conversation, Claude, Cursor and Codex are the participants, and every task ends up as a PR you review and merge from your phone.

> Work in progress. See `PROGRESS.md`.

## Start building with Claude Code

1. **Make a small sandbox repo** on GitHub (any tiny project with a test) and clone it. That's what the agents practice on first.
2. In this folder:
   ```bash
   git init && git add . && git commit -m "Project docs and design spec"
   cp server/.env.example server/.env          # then fill it in
   cp server/repos.example.json server/repos.json   # then point it at your sandbox repo
   ```
3. Open Claude Code in this folder and run:
   ```
   /next
   ```
   It reads `PROGRESS.md`, picks up M0, shows you a plan, and waits for your OK.
4. When a milestone is built and tested, run:
   ```
   /done
   ```
   It checks the milestone, updates `PROGRESS.md`, and gives you test steps.
5. For iOS screens (from M2 on):
   ```
   /screen Conversations list
   ```

### Before M2 (iOS): create the Xcode project yourself
Xcode → New Project → iOS App → name `AgentChat`, interface SwiftUI → save it inside `ios/`. Then drag `ios/AgentChat/Theme.swift` into the project.

## What's in here
| File | What it is |
|---|---|
| `PRD.md` | What to build: flows, API, data model, milestones |
| `DESIGN.md` | How the app looks: colors, type, every screen |
| `CLAUDE.md` | Instructions Claude Code reads automatically |
| `PROGRESS.md` | Where the build is at; updated each milestone |
| `.claude/commands/` | `/next`, `/done`, `/screen` shortcuts |
| `ios/AgentChat/Theme.swift` | All custom colors + sizes, light/dark |
| `design/mockups/` | Mockup screens as HTML (layout reference) |
| `server/.env.example`, `server/repos.example.json` | Config templates |

Mockups (live): https://claude.ai/artifact/TcFexNmyGbgeNwyJJhaAXe
