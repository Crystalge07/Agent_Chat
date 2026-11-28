//
//  AppSupport.swift
//  AgentChat
//
//  Small app-side helpers: writing the widget snapshot, and driving Live
//  Activities (PRD section 5) from WebSocket events.
//
//  Free Apple account: there's no push (APNs), so Live Activities only
//  update while the app is open and receiving WebSocket events. With the
//  paid account (M8), the server could update them remotely.
//

import ActivityKit
import Foundation

extension WidgetSnapshot {
    static func save(repos: [Repo]) {
        save(rows: repos.map {
            Row(repoId: $0.id, name: $0.displayName, status: $0.status, taskId: $0.statusTask?.id, taskTitle: $0.statusTask?.title, agent: $0.statusTask?.activeAgent)
        })
    }
}

@MainActor
final class LiveActivityController {
    // One activity per running task.
    private var activities: [String: Activity<AgentActivityAttributes>] = [:]

    /// Starts, updates, or ends the task's Live Activity to match its status.
    func update(task: AgentTask, progress: String?) {
        // The user can turn Live Activities off in Settings; respect that.
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let state = AgentActivityAttributes.ContentState(status: task.status.rawValue, progress: progress ?? statusText(task))

        if let activity = activities[task.id] {
            if task.isActive {
                Task { await activity.update(ActivityContent(state: state, staleDate: nil)) }
            } else {
                // Finished: show the final state briefly, then let iOS remove it.
                activities[task.id] = nil
                Task { await activity.end(ActivityContent(state: state, staleDate: nil), dismissalPolicy: .after(.now + 15 * 60)) }
            }
        } else if task.status == .running {
            let attributes = AgentActivityAttributes(
                taskId: task.id,
                taskTitle: task.title,
                agent: task.agent?.displayName ?? "Agent",
                repoName: task.repoId,
                startedAt: task.startedAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? .now
            )
            activities[task.id] = try? Activity.request(attributes: attributes, content: ActivityContent(state: state, staleDate: nil))
        }
    }

    private func statusText(_ task: AgentTask) -> String {
        switch task.status {
        case .waitingOnUser: "Needs you"
        case .inReview: "Ready for review"
        case .conflicted: "Conflicts with main"
        default: "Working…"
        }
    }
}
