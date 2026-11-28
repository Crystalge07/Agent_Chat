//
//  TaskActions.swift
//  AgentChat
//
//  Merge / Reject confirmations and the Review Changes sheet, shared by the
//  chat view and the task detail view. Written as a ViewModifier so both
//  screens get identical behavior from one `.taskActions(...)` line.
//

import SwiftUI

/// What the user asked to do; the modifier shows the matching alert/sheet.
@Observable
final class TaskActionState {
    var confirmMerge: String? // task id
    var confirmReject: String?
    var reviewing: String? // task id whose diff sheet is open
    var mergeSucceeded = 0 // bumps → success haptic
}

struct TaskActionsModifier: ViewModifier {
    @Environment(AppModel.self) private var model
    @Bindable var state: TaskActionState
    var onKeepGoing: () -> Void

    func body(content: Content) -> some View {
        content
            .alert("Merge this PR?", isPresented: isSet(\.confirmMerge), presenting: state.confirmMerge) { taskId in
                Button("Merge") { Task { await merge(taskId) } }
                Button("Cancel", role: .cancel) {}
            } message: { taskId in
                Text(mergeMessage(taskId))
            }
            .alert("Reject these changes?", isPresented: isSet(\.confirmReject), presenting: state.confirmReject) { taskId in
                Button("Reject", role: .destructive) { Task { await model.perform(.reject, on: taskId) } }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("Closes the PR and deletes the branch and worktree. This can't be undone.")
            }
            .sheet(item: Binding(get: { state.reviewing.map(IdentifiedID.init) }, set: { state.reviewing = $0?.id })) { item in
                ReviewChangesView(taskId: item.id, actions: state, onKeepGoing: onKeepGoing)
            }
            .sensoryFeedback(.success, trigger: state.mergeSucceeded)
    }

    private func merge(_ taskId: String) async {
        if await model.perform(.merge, on: taskId) {
            state.mergeSucceeded += 1
            state.reviewing = nil
        }
    }

    private func mergeMessage(_ taskId: String) -> String {
        guard let task = model.tasks[taskId] else { return "" }
        return "Squash-merges PR #\(task.prNumber ?? 0) into main and cleans up the branch."
    }

    /// Bool binding for "is this optional set?" (what .alert(isPresented:) needs).
    private func isSet(_ keyPath: ReferenceWritableKeyPath<TaskActionState, String?>) -> Binding<Bool> {
        Binding(get: { state[keyPath: keyPath] != nil }, set: { if !$0 { state[keyPath: keyPath] = nil } })
    }
}

/// `.sheet(item:)` needs an Identifiable value; this wraps a plain id string.
struct IdentifiedID: Identifiable {
    let id: String
}

extension View {
    func taskActions(_ state: TaskActionState, onKeepGoing: @escaping () -> Void = {}) -> some View {
        modifier(TaskActionsModifier(state: state, onKeepGoing: onKeepGoing))
    }
}

/// Shows the model's last error as an alert (and clears it on dismiss).
struct ErrorAlertModifier: ViewModifier {
    @Environment(AppModel.self) private var model
    func body(content: Content) -> some View {
        @Bindable var model = model
        content.alert("Something went wrong", isPresented: Binding(get: { model.lastError != nil && model.isConfigured }, set: { if !$0 { model.lastError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.lastError ?? "")
        }
    }
}

extension View {
    func errorAlert() -> some View { modifier(ErrorAlertModifier()) }
}
