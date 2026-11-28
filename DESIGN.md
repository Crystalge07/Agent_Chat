# DESIGN.md: AgentChat iOS UI spec

The look is **"clean iMessage"**: it should feel like Apple's Messages app, but each conversation is a repo and the participants are coding agents. Light and dark mode both supported.

Mockups (live canvas): https://claude.ai/artifact/TcFexNmyGbgeNwyJJhaAXe (row 1 = the chosen iMessage style, light + dark)

**Rule of thumb for SwiftUI:** use Apple's built-in system colors and fonts wherever they exist (`.systemBackground`, `.secondaryLabel`, `.body`, etc.) so dark mode, Dynamic Type and accessibility come for free. Only use the custom colors below for things Apple doesn't have (status dots, diff lines, avatar gradient). `Theme.swift` has all of them.

---

## 1. Colors

| Token | Light | Dark | SwiftUI |
|---|---|---|---|
| Background | `#FFFFFF` | `#000000` | `Color(.systemBackground)` |
| Grouped background (sheets) | `#F2F2F7` | `#000000` | `Color(.systemGroupedBackground)` |
| Cell / card | `#FFFFFF` | `#1C1C1E` | `Color(.secondarySystemGroupedBackground)` |
| Nav bar | `#F9F9F9` | `#161618` | `.toolbarBackground(.bar)` |
| Primary text | `#000000` | `#FFFFFF` | `.primary` |
| Secondary text | `#6C6C70` | `#98989F` | `.secondary` |
| Separator | `#C6C6C8` | `#38383A` | `Color(.separator)` |
| Accent / links / sent bubble | `#0A6CFF` | `#0A6CFF` (links `#3B8CFF`) | `Theme.accent` |
| Received bubble | `#E9E9EB` | `#26262A` | `Theme.receivedBubble` |
| Search field / chips | `#EEEEEF` | `#1C1C1E` | `Color(.tertiarySystemFill)` |
| Destructive | `#D70015` | `#FF6961` | `.red` |
| Accent tint (secondary button bg) | `#E3EEFF` | `#0F2747` | `Theme.accentTint` |

### Status dots (small + muted on purpose)
Status is **grey secondary text + a 7pt colored dot**, never colored text or big pills.

| Status | Light | Dark | Label |
|---|---|---|---|
| Ready for review | `#4FA36B` | `#5FBF7C` | "Ready for review" |
| Needs you | `#D49A3A` | `#E0AB4E` | "Needs you" |
| Running | `#5B8BE0` | `#6E9BF0` | "Running · 6m" |
| Conflicted | `#D49A3A` | `#E0AB4E` | "Conflicts with main" |
| Idle / merged | no dot | no dot | (no status line) |

### Diff lines
| Line | Background (light / dark) | Text (light / dark) |
|---|---|---|
| Added | `#E7F5EC` / `#12301C` | `#1D5A33` / `#A3E4B5` |
| Removed | `#FCEDED` / `#3A1618` | `#8A1F1F` / `#F4AFAF` |
| Context | clear | `#3A3A3C` / `#C7C7CC` |
| Line numbers + hunk header | clear | secondary text |

### Avatars
- **Repos and agents:** iOS contact-placeholder style: circle, vertical gradient `#6E7179 → #54575E`, white initials (semibold).
- Repo initials: first letters of the words (Hope Drone → "HD"). Agents: "C" (Claude), "Cu" (Cursor), "Cx" (Codex).
- **Agent logos:** replace agent initials with the official logo images from each company's brand/press page. Add them to `Assets.xcassets` as `agent-claude`, `agent-cursor`, `agent-codex`, and fall back to initials if an image is missing.

---

## 2. Type

System font only (SF Pro / SF Mono): `.font(.system(...))`. Support Dynamic Type.

| Use | Size / weight | SwiftUI style |
|---|---|---|
| Screen title ("Agents") | 34 bold | `.largeTitle.bold()` |
| Nav title | 17 semibold | `.headline` |
| Conversation name | 17 semibold | `.headline` |
| Message bubble text | 17 regular | `.body` |
| Preview / body secondary | 15 regular | `.subheadline` |
| Status line, sender name in group | 13 / 11 regular | `.footnote` / `.caption2` |
| Timestamps ("**Today** 8:24 PM", "**Read** 8:25 PM") | 11, first word semibold | `.caption2` |
| Code / diff | 12 SF Mono | `.system(size: 12, design: .monospaced)` |

---

## 3. Spacing + shapes

- Screen side padding: 16
- Message bubbles: corner radius 18, padding 7 vertical / 13 horizontal, max width 75% of screen
- Gap between bubbles: 2 when the same sender is consecutive, 12–14 when the sender changes
- Cards / grouped cells: corner radius 12
- Big buttons: corner radius 14, height ~50
- Avatars: 52 in the list, 28 next to bubbles, 40 center + 30 sides in the chat header cluster
- Touch targets ≥ 44pt
- Separators: 0.5pt, inset to start after the avatar

---

## 4. Screens

### 4.1 Conversations ("Agents")
- Nav: **Edit** (left), **compose** icon (right, starts a new task), large title "Agents", search bar with mic icon
- Row (`List`, plain style):
  - blue unread dot (10pt) in the left gutter
  - 52pt avatar
  - name (headline) + time + chevron `›` on the right (secondary)
  - preview: "Agent: last message", 2 lines max, secondary
  - optional status line: dot + "Ready for review" / "Needs you" / "Running · 6m"
- Swipe actions: Stop (running), Mute
- Tap → Chat

### 4.2 Chat (one repo)
- Nav bar (`.bar` material):
  - left: back chevron + unread count badge
  - center: avatar cluster (agents in this repo, middle one bigger) with repo name + tiny `›` under it. Tap → repo info (branch, agents, open PRs).
  - right: video-call icon (reserved for voice later; can open repo info for now)
- Timestamp separators centered: "**Today** 8:24 PM"
- **My messages:** right-aligned blue bubbles, white text, `@Agent` mentions bold
- **Agent messages:** left-aligned grey bubbles, sender name above the first bubble in a run, 28pt avatar next to the last bubble in a run
- **Result card** (when a task is ready):
  - grey bubble, wider (up to ~78%)
  - agent's plain-English summary (body)
  - 2–3 step lines with small grey checkmarks (secondary)
  - status line: dot + "Ready for review · 3 files · PR #12"
  - bottom action row split by a hairline: **View Diff | Merge** (accent-colored text, Merge semibold)
- **Question from an agent:** grey bubble + "Needs you" status line. If the agent gave options, show them as tappable reply chips under the bubble.
- **Conflict:** grey bubble: "Conflicts with main after 'Fix takeoff bug' (Claude) merged · flight.py", action row **Fix Conflicts | View**
- **Typing indicator** while an agent works: grey bubble with 3 dots (fading greys) + the two little tail circles
- **Read receipt** under my last message: "**Read** 8:25 PM"
- **Composer:**
  - `+` circle button (left)
  - rounded text field, placeholder "iMessage"
  - blue circular up-arrow send button inside the field once there's text
  - when I type `@`: a row of **agent chips** appears above the field (avatar + name), filtered as I type; tapping inserts the mention

### 4.3 Task detail
Same chat styling, filtered to one task: its messages, a collapsible "Activity" log (agent steps), and the action row pinned at the bottom.

### 4.4 Review Changes (sheet)
- Grouped background, nav: **Close** (left), title "Review Changes"
- Summary cell: agent avatar, task title (headline), one-line explanation (secondary), status line "Tests passing · +42 −7"
- File picker: native **segmented control** when ≤ 4 files, otherwise a horizontal scroll of chips. Each shows filename (+/- counts optional)
- Diff cell (radius 12): hunk header line in secondary mono, then lines with line number, `+`/`−` sign, code. Long lines scroll horizontally. No wrapping.
- Bottom buttons, stacked:
  1. **Merge PR**: filled accent, white text
  2. **Keep Going**: accent tint background, accent text
  3. **Reject Changes**: plain destructive text
- "Open on GitHub" link in the toolbar or under the summary

### 4.5 Settings
Server URL, token (Keychain), ntfy topic, default agent per repo, dark/light/system appearance.

---

## 5. Motion + feedback
- New messages animate in like Messages (slide up + fade)
- Haptic: light on send, success on Merge, warning on conflict
- Typing dots pulse while the agent is running

## 6. Accessibility
- Every icon-only button has an accessibility label ("Send", "New task", "Back to Agents")
- Status meaning never relies on color alone: the dot always has text next to it
- Diff lines expose "Added line 43: …" / "Removed line 43: …" to VoiceOver
- Text contrast ≥ 4.5:1 in both modes (the colors above already pass)
