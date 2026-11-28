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

    @State private var isSending = false
    @State private var sendCount = 0 // changes on each send → triggers the haptic

    var body: some View {
        VStack(spacing: 6) {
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
