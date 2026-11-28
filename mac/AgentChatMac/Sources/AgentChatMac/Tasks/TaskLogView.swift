//
//  TaskLogView.swift
//  AgentChatMac
//
//  A live view of one task (PRD 4.11 "demo mode"), styled like the iPhone
//  chat (DESIGN.md 4.2) instead of a terminal:
//
//    - my prompt and answers: blue bubbles on the right
//    - the agent's steps: quiet grey lines (commands in mono, edit previews
//      in green/red), like the iPhone's "Activity" log
//    - a question: grey bubble + "Needs you"
//    - the result: grey card with summary, stats and the PR link
//    - while the agent works: the three-dot typing bubble
//
//  View-only: closing the window never stops the agent.
//

import AppKit
import SwiftUI

struct TaskLogView: View {
    let reader: TaskLogReader
    let title: String
    let repoName: String
    let agent: String? // "claude", for the avatar
    let agentName: String // "Claude"

    @State private var followTail = true

    var body: some View {
        VStack(spacing: 0) {
            header
            RowSeparator()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 6) {
                        if reader.entries.isEmpty {
                            Text(reader.fileExists ? "Waiting for the first step…" : "Waiting for \(reader.fileURL.lastPathComponent)…")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity)
                                .padding(.top, 20)
                        }
                        ForEach(reader.entries) { entry in
                            ChatRow(entry: entry, agent: agent, agentName: agentName).id(entry.id)
                        }
                        if !reader.isFinished, !reader.entries.isEmpty {
                            TypingBubble(agent: agent).padding(.top, 4)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .textSelection(.enabled) // copy commands/output out of the window
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .background(Theme.chatBackground)
                .onChange(of: reader.entries.count) {
                    // Stick to the newest message, like Messages, unless turned off.
                    if followTail { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("end", anchor: .bottom) } }
                }
                .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            }
            RowSeparator()
            footer
        }
        .frame(minWidth: 520, minHeight: 360)
        .onAppear { reader.start() }
        .onDisappear { reader.stop() }
    }

    /// Like the iPhone chat's nav bar: avatar in the middle, repo name under
    /// it, then the task in small grey text.
    private var header: some View {
        VStack(spacing: 3) {
            Avatar(initials: Avatar.agentInitials(agent), size: 34)
            Text(repoName).font(.system(size: 12, weight: .semibold))
            Text("\(agentName) · \(title)")
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .padding(.horizontal, 40)
        }
        .frame(maxWidth: .infinity)
        // The title bar is transparent with content under it; leave room for
        // the traffic-light buttons above the avatar.
        .padding(.top, 30)
        .padding(.bottom, 10)
        .background(.bar) // the same translucent material as an iOS nav bar
    }

    private var footer: some View {
        HStack {
            Text("View only. Closing this window doesn't stop the agent.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Spacer()
            Text("Follow").font(.caption).foregroundStyle(.secondary)
            Toggle("Follow", isOn: $followTail)
                .toggleStyle(.switch)
                .tint(Theme.accent) // our blue when on, like the iPhone app
                .labelsHidden()
                .controlSize(.mini)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.bar)
    }
}

// MARK: - One log entry, as a chat row

private struct ChatRow: View {
    let entry: LogEntry
    let agent: String?
    let agentName: String

    var body: some View {
        switch entry.type {
        case "prompt", "answer":
            MyBubble(text: entry.text ?? "").padding(.top, 8)
        case "progress":
            ActivityLine(text: entry.text ?? "", detail: entry.detail)
        case "question":
            AgentBubble(agent: entry.agent ?? agent) {
                Text(entry.text ?? "").font(Theme.bubbleText)
                StatusLine(text: "Needs you", color: Theme.statusNeedsYou)
            }
            .padding(.top, 8)
        case "result":
            AgentBubble(agent: entry.agent ?? agent) {
                Text("\(agentName) finished").font(.system(size: 14, weight: .semibold))
                if let text = entry.text { Text(text).font(Theme.bubbleText) }
                StatusLine(text: resultStatus, color: Theme.statusReady)
                if let link = entry.prUrl.flatMap(URL.init(string:)) {
                    // The action row under a result card (DESIGN.md 4.2), split by a hairline.
                    RowSeparator().padding(.horizontal, -13)
                    Link("Open Pull Request", destination: link)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.link)
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.top, 8)
        case "error":
            AgentBubble(agent: entry.agent ?? agent) {
                Text(entry.text ?? "Something went wrong").font(Theme.bubbleText).foregroundStyle(.red)
            }
            .padding(.top, 8)
        case "status", "system":
            // Centered grey text, like the iPhone's "Today 8:24 PM" separators.
            Text(centerText)
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        default:
            EmptyView()
        }
    }

    private var resultStatus: String {
        // "Ready for review · 3 files +42 −7"
        ["Ready for review", entry.stats].compactMap { $0 }.joined(separator: " · ")
    }

    private var centerText: String {
        if entry.type == "status" {
            return (entry.status ?? "").replacingOccurrences(of: "_", with: " ").capitalized
        }
        return entry.text ?? ""
    }
}

/// My message: blue bubble on the right, white text (max ~75% wide).
private struct MyBubble: View {
    let text: String

    var body: some View {
        HStack {
            Spacer(minLength: 80) // keeps the bubble from spanning the whole window
            Text(text)
                .font(Theme.bubbleText)
                .foregroundStyle(.white)
                .padding(.vertical, 7)
                .padding(.horizontal, 13)
                .background(Theme.accent, in: RoundedRectangle(cornerRadius: Theme.bubbleRadius, style: .continuous))
        }
    }
}

/// An agent message: small avatar + grey bubble on the left.
/// Generic over `Content` so each kind (question, result, error) fills it differently.
private struct AgentBubble<Content: View>: View {
    let agent: String?
    @ViewBuilder let content: Content

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Avatar(initials: Avatar.agentInitials(agent), size: Theme.avatarBubble)
            VStack(alignment: .leading, spacing: 6) { content }
                .padding(.vertical, 8)
                .padding(.horizontal, 13)
                .background(Theme.receivedBubble, in: RoundedRectangle(cornerRadius: Theme.bubbleRadius, style: .continuous))
            Spacer(minLength: 60)
        }
    }
}

/// One agent step, quiet and grey: "$ pytest -q" in mono, other steps in
/// small text, with a few lines of -/+ edit preview under edits.
private struct ActivityLine: View {
    let text: String
    let detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: text.hasPrefix("$ ") ? "terminal" : "circle.fill")
                    .font(.system(size: text.hasPrefix("$ ") ? 10 : 4))
                    .foregroundStyle(.tertiary)
                    .frame(width: 12)
                if text.hasPrefix("$ ") {
                    Text(text.dropFirst(2)).font(Theme.code).foregroundStyle(.primary)
                } else {
                    Text(text).font(.footnote).foregroundStyle(.secondary)
                }
            }
            if let detail { EditPreview(text: detail).padding(.leading, 18) }
        }
        // Lines up with the text in agent bubbles (avatar + gap).
        .padding(.leading, Theme.avatarBubble + 8)
    }
}

/// A few lines of "- old / + new" under an edit step, in the iOS diff colors.
private struct EditPreview: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(text.split(separator: "\n", omittingEmptySubsequences: false).enumerated()), id: \.offset) { _, line in
                Text(String(line))
                    .font(Theme.code)
                    .foregroundStyle(line.hasPrefix("+") ? Theme.diffAddedText : line.hasPrefix("-") ? Theme.diffRemovedText : Color.secondary)
            }
        }
    }
}

/// The iMessage "typing…" bubble: three grey dots pulsing in turn.
private struct TypingBubble: View {
    let agent: String?

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Avatar(initials: Avatar.agentInitials(agent), size: Theme.avatarBubble)
            // TimelineView redraws on a schedule (here ~6x a second), which
            // drives the pulse without any timers or state of our own.
            TimelineView(.periodic(from: .now, by: 0.18)) { context in
                let step = Int(context.date.timeIntervalSinceReferenceDate / 0.18) % 3
                HStack(spacing: 4) {
                    ForEach(0..<3) { index in
                        Circle()
                            .fill(Color.secondary)
                            .opacity(index == step ? 0.9 : 0.35)
                            .frame(width: 7, height: 7)
                    }
                }
                .padding(.vertical, 11)
                .padding(.horizontal, 14)
                .background(Theme.receivedBubble, in: Capsule())
            }
            Spacer()
        }
        .accessibilityLabel("Agent is working")
    }
}
