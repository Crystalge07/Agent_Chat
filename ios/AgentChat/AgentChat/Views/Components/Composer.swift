//
//  Composer.swift
//  AgentChat
//
//  The message field at the bottom of a chat (DESIGN.md 4.2 "Composer"):
//  + button, rounded field, blue send arrow once there's text, and @mention
//  chips that appear as soon as you type "@".
//

import SwiftUI

struct Composer: View {
    @Binding var text: String
    var placeholder = "iMessage"
    var onSend: (String) async -> Bool
    // Lets a parent focus the field (e.g. "Keep going" button).
    var focus: FocusState<Bool>.Binding
    // Set when you swipe-reply to a bubble in the repo chat: shows the
    // "Replying to…" bar. The parent decides where the message goes; this
    // view only displays it. nil (the default) = no bar, e.g. in Task Detail.
    var replyingTo: ReplyTarget? = nil
    var onCancelReply: () -> Void = {}

    @State private var isSending = false
    @State private var sendCount = 0 // changes on each send → triggers the haptic

    var body: some View {
        VStack(spacing: 6) {
            if let replyingTo {
                ReplyBar(target: replyingTo, onCancel: onCancelReply)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let query = mentionQuery {
                MentionChips(query: query) { agent in insertMention(agent) }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            HStack(alignment: .bottom, spacing: 8) {
                Button {
                    // "+" starts a mention, the quickest way to pick an agent.
                    if !text.hasSuffix("@") { text += text.isEmpty || text.hasSuffix(" ") ? "@" : " @" }
                    focus.wrappedValue = true
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 34, height: 34)
                        .background(Color(.tertiarySystemFill), in: Circle())
                }
                .accessibilityLabel("Mention an agent")

                HStack(alignment: .bottom) {
                    TextField(placeholder, text: $text, axis: .vertical)
                        .lineLimit(1...6)
                        .focused(focus)
                        .padding(.vertical, 7)
                        .padding(.leading, 12)
                    if !trimmed.isEmpty {
                        Button { Task { await send() } } label: {
                            Image(systemName: "arrow.up.circle.fill")
                                .font(.system(size: 28))
                                .foregroundStyle(Theme.accent)
                        }
                        .disabled(isSending)
                        .padding(.trailing, 3)
                        .padding(.bottom, 2)
                        .accessibilityLabel("Send")
                    }
                }
                .overlay(Capsule().stroke(Color(.separator), lineWidth: 0.5))
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.bar)
        .animation(.easeOut(duration: 0.15), value: mentionQuery)
        .animation(.easeOut(duration: 0.2), value: replyingTo)
        .sensoryFeedback(.impact(weight: .light), trigger: sendCount) // haptic on send
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// If the last word starts with "@", the text after it (what to filter by).
    private var mentionQuery: String? {
        guard let lastWord = text.split(separator: " ", omittingEmptySubsequences: false).last, lastWord.hasPrefix("@") else { return nil }
        let query = String(lastWord.dropFirst()).lowercased()
        // Hide chips once the mention is complete ("@claude").
        return Agent.allCases.contains(where: { $0.rawValue == query }) ? nil : query
    }

    private func insertMention(_ agent: Agent) {
        // Replace the partial "@cl" with "@Claude ".
        var words = text.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        words.removeLast()
        words.append("@\(agent.displayName) ")
        text = words.joined(separator: " ")
    }

    private func send() async {
        let message = trimmed
        guard !message.isEmpty else { return }
        isSending = true
        sendCount += 1
        text = ""
        if !(await onSend(message)) { text = message } // put it back if it failed
        isSending = false
    }
}

/// What a swipe-reply points at: the task the message will go to, plus the
/// text shown in the "Replying to…" bar.
struct ReplyTarget: Equatable {
    let taskId: String
    let who: String       // "Claude", or "yourself" for my own bubble
    let taskTitle: String
    let quote: String     // the bubble's text, shown on one line
}

/// "Replying to Claude · Fix takeoff bug" + a one-line quote and a cancel ✕.
struct ReplyBar: View {
    let target: ReplyTarget
    let onCancel: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            // A thin bar on the left, like a quoted message.
            Capsule().fill(Theme.accent).frame(width: 3)
            VStack(alignment: .leading, spacing: 1) {
                Text("Replying to \(target.who) · \(target.taskTitle)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Text(target.quote)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
            Button(action: onCancel) {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(.secondary)
                    .frame(width: 44, height: 44) // 44pt touch target (DESIGN.md)
            }
            .accessibilityLabel("Cancel reply")
        }
        .frame(height: 40)
        .padding(.leading, 8)
        .accessibilityElement(children: .contain)
    }
}

/// Agent chips above the field, filtered by what you've typed after "@".
struct MentionChips: View {
    let query: String
    let onPick: (Agent) -> Void

    var body: some View {
        let matches = Agent.allCases.filter { query.isEmpty || $0.rawValue.hasPrefix(query) }
        if !matches.isEmpty {
            HStack(spacing: 8) {
                ForEach(matches) { agent in
                    Button { onPick(agent) } label: {
                        HStack(spacing: 6) {
                            Avatar(initials: agent.initials, logoAsset: agent.logoAsset, size: 24)
                            Text(agent.displayName).font(.subheadline.weight(.medium))
                        }
                        .padding(.leading, 4)
                        .padding(.trailing, 12)
                        .padding(.vertical, 4)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Mention \(agent.displayName)")
                }
                Spacer()
            }
            .padding(.horizontal, 2)
        }
    }
}
