//
//  Bubbles.swift
//  AgentChat
//
//  Every kind of chat bubble (DESIGN.md 4.2): mine (blue, right), an
//  agent's (grey, left), the result card, questions with reply chips,
//  system notices (conflicts, overlap warnings), and the typing indicator.
//

import SwiftUI

/// The rounded bubble shape + padding shared by all bubbles.
private struct BubbleBackground: ViewModifier {
    let mine: Bool
    func body(content: Content) -> some View {
        content
            .padding(.vertical, 7)
            .padding(.horizontal, 13)
            .background(mine ? Theme.accent : Theme.receivedBubble, in: RoundedRectangle(cornerRadius: Theme.bubbleRadius, style: .continuous))
            .foregroundStyle(mine ? Color.white : Color.primary)
    }
}

extension View {
    func bubble(mine: Bool) -> some View { modifier(BubbleBackground(mine: mine)) }
}

/// Renders "@Claude fix it" with the mention bold (DESIGN.md: mentions bold).
func mentionText(_ text: String) -> Text {
    var attributed = AttributedString(text)
    // Find each "@word" and bold it.
    var searchStart = attributed.startIndex
    while let range = attributed[searchStart...].range(of: "@") {
        var end = range.upperBound
        while end < attributed.endIndex, attributed.characters[end].isLetter { end = attributed.index(afterCharacter: end) }
        if end > range.upperBound { attributed[range.lowerBound..<end].font = .body.bold() }
        searchStart = end
    }
    return Text(attributed)
}

// MARK: - Message row (picks the right bubble for each kind)

struct MessageRow: View {
    let message: ChatMessage
    let task: AgentTask?
    /// Show the sender's name above (first bubble in a run from this agent).
    var showSender = false
    /// Show the 28pt avatar beside it (last bubble in a run).
    var showAvatar = false
    var onAction: (BubbleAction) -> Void = { _ in }

    enum BubbleAction {
        case viewDiff(String)
        case merge(String)
        case fixConflicts(String)
        case openTask(String)
        case reply(String, taskId: String)
    }

    var body: some View {
        switch message.kind {
        case .system:
            SystemNotice(message: message, onAction: onAction)
        case .progress:
            EmptyView() // progress lives in the task's Activity log, not the chat
        default:
            if message.isMine {
                HStack {
                    Spacer(minLength: 60)
                    mentionText(message.text).bubble(mine: true)
                }
                .accessibilityLabel("You: \(message.text)")
            } else {
                agentRow
            }
        }
    }

    private var agentRow: some View {
        HStack(alignment: .bottom, spacing: 6) {
            // Keep the column even when the avatar is hidden.
            Group {
                if showAvatar { Avatar(agentName: message.author, size: Theme.avatarBubble) } else { Color.clear }
            }
            .frame(width: Theme.avatarBubble, height: Theme.avatarBubble)

            VStack(alignment: .leading, spacing: 2) {
                if showSender {
                    Text(message.agent?.displayName ?? message.author.capitalized)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .padding(.leading, 12)
                }
                switch message.kind {
                case .result: ResultCard(message: message, task: task, onAction: onAction)
                case .question: QuestionBubble(message: message, task: task, onAction: onAction)
                case .error: ErrorBubble(message: message)
                default: Text(message.text).bubble(mine: false)
                }
            }
            Spacer(minLength: 40)
        }
    }
}

// MARK: - Result card

/// The "task is ready" card: summary, status line, View Diff | Merge.
struct ResultCard: View {
    let message: ChatMessage
    let task: AgentTask?
    var onAction: (MessageRow.BubbleAction) -> Void

    var body: some View {
        let meta = message.meta
        VStack(alignment: .leading, spacing: 8) {
            Text(message.text)
                .padding(.horizontal, 13)
                .padding(.top, 8)

            if let task {
                VStack(alignment: .leading, spacing: 3) {
                    if let tests = meta?.testsStatus, tests != "not_run" {
                        stepLine(tests == "passed" ? "Tests passing" : "Tests failing", ok: tests == "passed")
                    }
                    if let files = meta?.filesChanged, files > 0 {
                        stepLine("\(files) file\(files == 1 ? "" : "s") changed · +\(meta?.additions ?? 0) −\(meta?.deletions ?? 0)", ok: true)
                    }
                }
                .padding(.horizontal, 13)

                StatusLine(status: task.status.rawValue, extra: task.prNumber.map { "PR #\($0)" })
                    .padding(.horizontal, 13)
            }

            // Action row, split by a hairline (only when there's something to review).
            if let task, meta?.noChanges != true, task.status == .inReview || task.status == .conflicted {
                Divider()
                HStack(spacing: 0) {
                    actionButton("View Diff") { onAction(.viewDiff(task.id)) }
                    Divider().frame(height: 22)
                    if task.status == .conflicted {
                        actionButton("Fix Conflicts", bold: true) { onAction(.fixConflicts(task.id)) }
                    } else {
                        actionButton("Merge", bold: true) { onAction(.merge(task.id)) }
                    }
                }
                .padding(.bottom, 4)
            } else {
                Spacer().frame(height: 2)
            }
        }
        .padding(.bottom, 4)
        .background(Theme.receivedBubble, in: RoundedRectangle(cornerRadius: Theme.bubbleRadius, style: .continuous))
        .containerRelativeFrame(.horizontal) { width, _ in width * 0.78 } // up to ~78% wide
        .fixedSize(horizontal: false, vertical: true)
    }

    private func stepLine(_ text: String, ok: Bool) -> some View {
        Label(text, systemImage: ok ? "checkmark" : "xmark")
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .labelStyle(.titleAndIcon)
    }

    private func actionButton(_ title: String, bold: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .fontWeight(bold ? .semibold : .regular)
                .foregroundStyle(Theme.link)
                .frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Question

/// An agent's question: grey bubble + "Needs you", with reply chips if it gave options.
struct QuestionBubble: View {
    let message: ChatMessage
    let task: AgentTask?
    var onAction: (MessageRow.BubbleAction) -> Void

    var body: some View {
        // Only the open question gets chips + the badge; answered ones are plain.
        let isOpen = task?.status == .waitingOnUser
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 4) {
                Text(message.text)
                if isOpen { StatusLine(status: "waiting_on_user") }
            }
            .bubble(mine: false)

            if isOpen, let options = message.meta?.options, let taskId = message.taskId {
                // A horizontal row of tappable chips that wrap onto new lines if needed.
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(options, id: \.self) { option in
                            Button(option) { onAction(.reply(option, taskId: taskId)) }
                                .font(.subheadline)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(Theme.accentTint, in: Capsule())
                                .foregroundStyle(Theme.link)
                        }
                    }
                }
            }
        }
    }
}

struct ErrorBubble: View {
    let message: ChatMessage
    var body: some View {
        Label(message.text, systemImage: "exclamationmark.triangle")
            .bubble(mine: false)
            .foregroundStyle(.red)
    }
}

// MARK: - System notice (conflicts, overlap warnings, "Queued behind Claude")

struct SystemNotice: View {
    let message: ChatMessage
    var onAction: (MessageRow.BubbleAction) -> Void

    var body: some View {
        if message.meta?.conflict == true, let taskId = message.taskId {
            // Conflict: grey bubble with Fix Conflicts | View (DESIGN.md 4.2).
            HStack {
                VStack(alignment: .leading, spacing: 0) {
                    Label(message.text, systemImage: "exclamationmark.triangle")
                        .padding(.horizontal, 13)
                        .padding(.vertical, 8)
                    Divider()
                    HStack(spacing: 0) {
                        Button("Fix Conflicts") { onAction(.fixConflicts(taskId)) }
                            .fontWeight(.semibold)
                            .frame(maxWidth: .infinity, minHeight: 36)
                        Divider().frame(height: 22)
                        Button("View") { onAction(.openTask(taskId)) }
                            .frame(maxWidth: .infinity, minHeight: 36)
                    }
                    .foregroundStyle(Theme.link)
                    .buttonStyle(.plain)
                }
                .background(Theme.receivedBubble, in: RoundedRectangle(cornerRadius: Theme.bubbleRadius, style: .continuous))
                Spacer(minLength: 40)
            }
            .padding(.leading, Theme.avatarBubble + 6)
        } else {
            Text(message.text)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 24)
                .padding(.vertical, 2)
        }
    }
}

// MARK: - Typing indicator

/// Three pulsing dots in a grey bubble while an agent works (DESIGN.md 4.2 + 5).
struct TypingIndicator: View {
    let agentName: String?
    let progress: String?
    @State private var phase = 0.0

    var body: some View {
        HStack(alignment: .bottom, spacing: 6) {
            Avatar(agentName: agentName, size: Theme.avatarBubble)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    ForEach(0..<3) { i in
                        Circle()
                            .fill(Color.secondary)
                            .frame(width: 8, height: 8)
                            // Each dot fades on a slight delay → the "wave".
                            .opacity(0.3 + 0.7 * max(0, sin(phase - Double(i) * 0.8)))
                    }
                }
                .padding(.vertical, 12)
                .padding(.horizontal, 14)
                .background(Theme.receivedBubble, in: Capsule())
                if let progress {
                    Text(progress)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .padding(.leading, 6)
                }
            }
            Spacer()
        }
        .onAppear {
            withAnimation(.linear(duration: 1.2).repeatForever(autoreverses: false)) { phase = .pi * 2 }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(agentName?.capitalized ?? "Agent") is working. \(progress ?? "")")
    }
}

// MARK: - Task card

/// Shown under the message that started a task: "Fix takeoff bug · Claude · Running".
struct TaskCard: View {
    let task: AgentTask

    var body: some View {
        HStack(spacing: 10) {
            Avatar(agentName: task.activeAgent, size: Theme.avatarBubble)
            VStack(alignment: .leading, spacing: 2) {
                Text(task.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                HStack(spacing: 4) {
                    Text(task.agent?.displayName ?? "Agent")
                    if let position = task.queuePosition, task.status == .queued { Text("· #\(position) in line") }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                StatusLine(status: task.status.rawValue, startedAt: task.startedAt)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
        }
        .padding(10)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous).stroke(Color(.separator), lineWidth: 0.5))
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the task")
    }
}
