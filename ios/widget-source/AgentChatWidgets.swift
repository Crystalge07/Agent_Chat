//
//  AgentChatWidgets.swift
//  AgentChatWidgets (widget extension target)
//
//  1. A home/lock-screen widget: each repo's status dot + current task.
//  2. The Live Activity / Dynamic Island: "Claude · running tests · 4m".
//
//  Widgets can't run the app's code or hold a network connection, so they
//  read the snapshot the app saves to the shared App Group (SharedStore.swift).
//  Also add Theme.swift and Shared/SharedStore.swift to this target.
//

import ActivityKit
import SwiftUI
import WidgetKit

// `@main` on a WidgetBundle makes this the extension's entry point.
@main
struct AgentChatWidgetBundle: WidgetBundle {
    var body: some Widget {
        AgentStatusWidget()
        AgentLiveActivity()
    }
}

// MARK: - Status widget

struct StatusEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
}

/// A TimelineProvider tells iOS what to show and when to refresh. The app
/// also forces a refresh (WidgetCenter.reloadAllTimelines) when data changes.
struct StatusProvider: TimelineProvider {
    func placeholder(in context: Context) -> StatusEntry {
        StatusEntry(date: .now, snapshot: WidgetSnapshot(rows: [
            .init(repoId: "hope-drone", name: "Hope Drone", status: "in_review", taskId: nil, taskTitle: "Fix takeoff bug", agent: "claude"),
            .init(repoId: "sandbox", name: "Sandbox", status: "running", taskId: nil, taskTitle: "Add GPS tests", agent: "cursor"),
        ], updatedAt: .now))
    }

    func getSnapshot(in context: Context, completion: @escaping (StatusEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : StatusEntry(date: .now, snapshot: WidgetSnapshot.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<StatusEntry>) -> Void) {
        let entry = StatusEntry(date: .now, snapshot: WidgetSnapshot.load())
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60))))
    }
}

struct AgentStatusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AgentStatus", provider: StatusProvider()) { entry in
            StatusWidgetView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Agents")
        .description("What each repo's agents are doing.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

struct StatusWidgetView: View {
    let entry: StatusEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let rows = entry.snapshot?.rows ?? []
        let limit = family == .systemMedium ? 4 : family == .accessoryRectangular ? 2 : 3
        VStack(alignment: .leading, spacing: 6) {
            if family != .accessoryRectangular {
                Text("Agents").font(.headline)
            }
            if rows.isEmpty {
                Text("Open AgentChat to load your repos.").font(.caption).foregroundStyle(.secondary)
            }
            ForEach(rows.prefix(limit), id: \.repoId) { row in
                // Each row deep-links to its task when there is one.
                Link(destination: URL(string: row.taskId.map { "agentchat://task/\($0)" } ?? "agentchat://home")!) {
                    HStack(spacing: 6) {
                        Circle().fill(dotColor(row.status)).frame(width: 7, height: 7)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(row.name).font(.caption.weight(.semibold)).lineLimit(1)
                            if let title = row.taskTitle, family != .systemSmall || row.status != "idle" {
                                Text(title).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func dotColor(_ status: String) -> Color {
        switch status {
        case "in_review": Theme.statusReady
        case "waiting_on_user", "conflicted": Theme.statusNeedsYou
        case "running": Theme.statusRunning
        case "error": .red
        default: .gray.opacity(0.4)
        }
    }
}

// MARK: - Live Activity

struct AgentLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AgentActivityAttributes.self) { context in
            // Lock screen / banner
            HStack(spacing: 12) {
                Image(systemName: "hammer.fill").foregroundStyle(Theme.statusRunning)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(context.attributes.agent) · \(context.attributes.taskTitle)").font(.subheadline.weight(.semibold)).lineLimit(1)
                    Text(context.state.progress).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer()
                // Text(timerInterval:) counts up live without the app doing anything.
                Text(timerInterval: context.attributes.startedAt...Date.distantFuture, countsDown: false)
                    .font(.caption.monospacedDigit())
                    .frame(width: 50)
            }
            .padding()
            .widgetURL(URL(string: "agentchat://task/\(context.attributes.taskId)"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(context.attributes.agent).font(.headline)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(timerInterval: context.attributes.startedAt...Date.distantFuture, countsDown: false)
                        .font(.caption.monospacedDigit())
                        .frame(width: 50)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading) {
                        Text(context.attributes.taskTitle).font(.subheadline).lineLimit(1)
                        Text(context.state.progress).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            } compactLeading: {
                Text(String(context.attributes.agent.prefix(1))).font(.caption.bold())
            } compactTrailing: {
                Text(timerInterval: context.attributes.startedAt...Date.distantFuture, countsDown: false)
                    .font(.caption2.monospacedDigit())
                    .frame(width: 40)
            } minimal: {
                Image(systemName: "hammer.fill")
            }
            .widgetURL(URL(string: "agentchat://task/\(context.attributes.taskId)"))
        }
    }
}
