//
//  ServerLogView.swift
//  AgentChatMac
//
//  The output of the server this app started (`npm run dev`), like the
//  Terminal tab you'd otherwise keep open. Only shows servers started from
//  the menu; one started in Terminal logs to that Terminal.
//

import AppKit
import SwiftUI

struct ServerLogView: View {
    let controller: ServerController

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        if controller.logLines.isEmpty {
                            Text(emptyText).foregroundStyle(.secondary)
                        }
                        ForEach(Array(controller.logLines.enumerated()), id: \.offset) { _, line in
                            Text(line).foregroundColor(color(for: line))
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .font(.system(size: 12, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .background(Color(nsColor: .textBackgroundColor))
                .onChange(of: controller.logLines.count) { proxy.scrollTo("end", anchor: .bottom) }
                .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            }
            Divider()
            HStack {
                Text(statusText).font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("Copy All") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(controller.logLines.joined(separator: "\n"), forType: .string)
                }
                .controlSize(.small)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
        .frame(minWidth: 520, minHeight: 260)
    }

    private var emptyText: String {
        if case .running(startedByApp: false) = controller.state {
            return "This server was started outside the app (e.g. in Terminal), so its output is there."
        }
        return "Start the server from the menu to see its output here."
    }

    private var statusText: String {
        switch controller.state {
        case .stopped: "Stopped"
        case .starting: "Starting…"
        case .running(let mine): mine ? "Running" : "Running (started outside the app)"
        case .stopping: "Stopping…"
        }
    }

    /// Light highlighting for the server's own log prefixes.
    private func color(for line: String) -> Color {
        if line.contains("error") || line.contains("Error") || line.hasPrefix("[config]") { return .red }
        if line.contains("warning") { return .orange }
        if line.hasPrefix("[http]") || line.hasPrefix("[claude]") || line.hasPrefix("[features]") { return .primary }
        return .secondary
    }
}
