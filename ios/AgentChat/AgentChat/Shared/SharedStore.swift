//
//  SharedStore.swift
//  AgentChat  (add this file to BOTH the app target and the widget target)
//
//  Widgets and Live Activities run in a separate process (the widget
//  extension) that can't see the app's memory. The app writes a small
//  snapshot to a shared "App Group" container, and the widget reads it.
//
//  ⚠️ Set `appGroupID` to the App Group you create in Xcode (Signing &
//  Capabilities → + App Groups) on both targets.
//

import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif
#if canImport(WidgetKit)
import WidgetKit
#endif

// `nonisolated`: this project makes every type @MainActor by default
// (SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor). Plain data/networking types
// don't touch the UI, and Siri (App Intents) / ActivityKit use them off the
// main thread, so they opt out of that default.

nonisolated enum SharedConfig {
    static let appGroupID = "group.com.agentchat.shared"
}

/// What the home/lock screen widget shows: each repo's status + current task.
nonisolated struct WidgetSnapshot: Codable, Sendable {
    struct Row: Codable, Hashable, Sendable {
        let repoId: String
        let name: String
        let status: String
        let taskId: String?
        let taskTitle: String?
        let agent: String?
    }

    let rows: [Row]
    let updatedAt: Date

    private static let key = "widgetSnapshot"

    static func load() -> WidgetSnapshot? {
        guard let data = UserDefaults(suiteName: SharedConfig.appGroupID)?.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    }

    /// Called by the app whenever the repo list refreshes.
    static func save(rows: [Row]) {
        let snapshot = WidgetSnapshot(rows: rows, updatedAt: Date())
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        UserDefaults(suiteName: SharedConfig.appGroupID)?.set(data, forKey: key)
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadAllTimelines() // ask iOS to redraw widgets
        #endif
    }
}

#if canImport(ActivityKit)
/// The data behind the "Claude · running tests · 4m" Live Activity.
/// `attributes` are fixed for the activity's life; `ContentState` changes.
nonisolated struct AgentActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var status: String // running | waiting_on_user | in_review | …
        var progress: String // latest step
    }

    let taskId: String
    let taskTitle: String
    let agent: String // "Claude"
    let repoName: String
    let startedAt: Date
}
#endif
