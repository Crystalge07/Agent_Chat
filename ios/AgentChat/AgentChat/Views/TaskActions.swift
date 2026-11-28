//
//  TaskActions.swift
//  AgentChat
//
//  Merge (one tap), Reject (confirmed) and the Review Changes sheet, shared by the
//  chat view and the task detail view. Written as a ViewModifier so both
//  screens get identical behavior from one `.taskActions(...)` line.
//

import SwiftUI

/// What the user asked to do; the modifier shows the matching alert/sheet.
@Observable
final class TaskActionState {
    // Merge is one tap: tapping Merge (card, task screen or Review sheet)
    // sets this, and the modifier merges right away. No "Are you sure?"
    // alert: the button already says Merge, and asking twice felt broken.
    var mergeRequested: String? // task id
    var merging: Set<String> = [] // task ids with a merge in flight (blocks a double tap)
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
            // `.onChange` runs whenever mergeRequested changes: take the id,
            // clear the request, and merge.
            .onChange(of: state.mergeRequested) { _, taskId in
                guard let taskId else { return }
                state.mergeRequested = nil
                Task { await merge(taskId) }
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
        // A second tap while the first merge is still talking to GitHub is
        // ignored, so one tap = one merge.
        guard !state.merging.contains(taskId) else { return }
        state.merging.insert(taskId)
        defer { state.merging.remove(taskId) }
        if await model.perform(.merge, on: taskId) {
            state.mergeSucceeded += 1
            state.reviewing = nil
        }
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
