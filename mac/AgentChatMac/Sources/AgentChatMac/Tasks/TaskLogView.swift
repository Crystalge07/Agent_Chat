//
//  TaskLogView.swift
//  AgentChatMac
//
//  A live, terminal-style view of one task (PRD 4.11 "demo mode"), drawn
//  natively: my prompt, each agent step, commands in bold, edit previews in
//  green/red, questions highlighted, and the result with its PR link.
//  View-only: closing the window never stops the agent.
//

import AppKit
import SwiftUI

struct TaskLogView: View {
    let reader: TaskLogReader
    let title: String
    let subtitle: String

    @State private var followTail = true

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 3) {
                        if reader.entries.isEmpty {
                            Text(reader.fileExists ? "Waiting for the first step…" : "Waiting for \(reader.fileURL.lastPathComponent)…")
                                .foregroundStyle(.secondary)
                        }
                        ForEach(reader.entries) { entry in
                            LogRow(entry: entry).id(entry.id)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .font(.system(size: 12, design: .monospaced))
                    .textSelection(.enabled) // copy commands/output out of the window
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .background(Color(nsColor: .textBackgroundColor))
                .onChange(of: reader.entries.count) {
                    // Stick to the newest line, like a terminal, unless turned off.
                    if followTail { withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo("end", anchor: .bottom) } }
                }
                .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            }
            Divider()
            footer
        }
        .frame(minWidth: 520, minHeight: 320)
        .onAppear { reader.start() }
        .onDisappear { reader.stop() }
    }

    private var header: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline).lineLimit(1)
                Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            if !reader.isFinished, !reader.entries.isEmpty {
                ProgressView().controlSize(.small)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private var footer: some View {
        HStack {
            Text("View only. Closing this window doesn't stop the agent.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Spacer()
            Toggle("Follow", isOn: $followTail)
                .toggleStyle(.checkbox)
                .font(.caption)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }
}

/// One log line, styled by its type (the same scheme as `npm run watch`).
private struct LogRow: View {
    let entry: LogEntry

    var body: some View {
        switch entry.type {
        case "prompt":
            (Text("you ❯ ").bold().foregroundColor(.accentColor) + Text(entry.text ?? ""))
                .padding(.top, 8)
        case "progress":
            VStack(alignment: .leading, spacing: 1) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    AgentLabel(agent: entry.agent)
                    progressText
                }
                if let detail = entry.detail { EditPreview(text: detail) }
            }
        case "question":
            (Text("? waiting on you: ").bold() + Text(entry.text ?? ""))
                .foregroundColor(.orange)
                .padding(.top, 6)
        case "answer":
            (Text("you ❯ ").bold().foregroundColor(.accentColor) + Text(entry.text ?? ""))
        case "result":
            VStack(alignment: .leading, spacing: 3) {
                Text("✔ \(AgentLabel.name(entry.agent)) finished").bold().foregroundColor(.green)
                if let text = entry.text { Text(text) }
                if let stats = entry.stats { Text(stats).foregroundStyle(.secondary) }
                if let link = entry.prUrl.flatMap(URL.init(string:)) {
                    Link(link.absoluteString, destination: link)
                }
            }
            .padding(.top, 8)
        case "status":
            Text("— \(entry.status ?? "") —").foregroundStyle(.secondary)
        case "system":
            Text("! \(entry.text ?? "")").foregroundColor(.orange)
        case "error":
            Text("✖ \(entry.text ?? "")").bold().foregroundColor(.red)
        default:
            EmptyView()
        }
    }

    /// Commands ("$ pytest -q") in bold; other steps dimmed.
    private var progressText: some View {
        let text = entry.text ?? ""
        return Group {
            if text.hasPrefix("$ ") { Text(text).bold() } else { Text(text).foregroundStyle(.secondary) }
        }
    }
}

/// The agent's name in its own color (Claude purple, Cursor teal, Codex green),
/// so parallel task windows are easy to tell apart.
private struct AgentLabel: View {
    let agent: String?

    var body: some View {
        Text(Self.name(agent)).bold().foregroundColor(Self.color(agent))
    }

    static func name(_ agent: String?) -> String {
        guard let agent, let first = agent.first else { return "agent" }
        return first.lowercased() + agent.dropFirst()
    }

    static func color(_ agent: String?) -> Color {
        switch agent {
        case "claude": .purple
        case "cursor": .teal
        case "codex": .green
        default: .blue
        }
    }
}

/// A few lines of "- old / + new" under an edit step.
private struct EditPreview: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(text.split(separator: "\n", omittingEmptySubsequences: false).enumerated()), id: \.offset) { _, line in
                Text(String(line))
                    .foregroundColor(line.hasPrefix("+") ? .green : line.hasPrefix("-") ? .red : .secondary)
            }
        }
        .padding(.leading, 24)
    }
}
