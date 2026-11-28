//
//  TaskDetailView.swift
//  AgentChat
//
//  One task, like a thread (PRD 4.3, DESIGN.md 4.3): just this task's
//  messages, a collapsible Activity log of the agent's steps, and the action
//  row pinned at the bottom. Messages typed here go to the same task: an
//  answer to a question, a follow-up ("Keep going"), or a handoff
//  ("@Cursor add tests").
//

import SwiftUI

struct TaskDetailView: View {
    let taskId: String
    @Environment(AppModel.self) private var model
    @State private var draft = ""
    @State private var actions = TaskActionState()
    @State private var showActivity = false
    @FocusState private var composerFocused: Bool

    private var task: AgentTask? { model.tasks[taskId] }
    private var all: [ChatMessage] { model.taskMessages[taskId] ?? [] }
    private var chat: [ChatMessage] { all.filter { $0.kind != .progress } }
    private var activity: [ChatMessage] { all.filter { $0.kind == .progress } }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if let task { summaryHeader(task) }

                if !activity.isEmpty {
                    DisclosureGroup(isExpanded: $showActivity) {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(activity) { step in
                                Text(step.text)
                                    .font(Theme.code)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                        }
                        .padding(.top, 6)
                    } label: {
                        Text("Activity · \(activity.count) steps").font(.subheadline.weight(.medium))
                    }
                    .padding(12)
                    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: Theme.cardRadius))
                    .padding(.vertical, 8)
                }

                ForEach(Array(chat.enumerated()), id: \.element.id) { index, message in
                    let previous = index > 0 ? chat[index - 1] : nil
                    let next = index + 1 < chat.count ? chat[index + 1] : nil
                    MessageRow(
                        message: message,
                        task: task,
                        showSender: !message.isMine && previous?.author != message.author,
                        showAvatar: !message.isMine && next?.author != message.author,
                        onAction: handle
                    )
                    .padding(.top, previous?.author == message.author ? 2 : 12)
                }

                if let task, task.status == .running {
                    TypingIndicator(agentName: task.activeAgent, progress: model.liveProgress[taskId]).padding(.top, 12)
                }
                Color.clear.frame(height: 8)
            }
            .padding(.horizontal, Theme.screenPadding)
            .animation(.easeOut(duration: 0.25), value: chat.count)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 0) {
                if let task { actionRow(task) }
                if task.map({ $0.status != .merged && $0.status != .rejected }) ?? true {
                    Composer(text: $draft, placeholder: placeholder, onSend: { text in await model.send(text, toTask: taskId) }, focus: $composerFocused)
                }
            }
        }
        .navigationTitle(task?.title ?? "Task")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let url = task?.prUrl.flatMap(URL.init(string:)) {
                ToolbarItem(placement: .topBarTrailing) {
                    Link(destination: url) { Image(systemName: "arrow.up.forward.square") }
                        .accessibilityLabel("Open on GitHub")
                }
            }
        }
        .task { await model.loadTask(taskId) }
        .taskActions(actions, onKeepGoing: { composerFocused = true })
        .errorAlert()
    }

    private var placeholder: String {
        switch task?.status {
        case .waitingOnUser: "Reply to \(task?.agent?.displayName ?? "the agent")…"
        case .inReview: "Keep going…"
        default: "Message"
        }
    }

    private func summaryHeader(_ task: AgentTask) -> some View {
        HStack(spacing: 10) {
            Avatar(agentName: task.activeAgent, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(task.title).font(.headline)
                HStack(spacing: 4) {
                    Text(task.branch ?? "Not started")
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                StatusLine(status: task.status.rawValue, startedAt: task.startedAt, extra: task.prNumber.map { "PR #\($0)" })
                if !task.conflictFiles.isEmpty, task.status == .conflicted {
                    Text(task.conflictFiles.joined(separator: ", ")).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.top, 12)
    }

    /// Buttons for what can be done right now, pinned above the composer.
    @ViewBuilder
    private func actionRow(_ task: AgentTask) -> some View {
        let buttons: [(String, Bool, () -> Void)] = switch task.status {
        case .inReview: [
            ("View Diff", false, { actions.reviewing = taskId }),
            ("Merge", true, { actions.mergeRequested = taskId }),
            ("Reject", false, { actions.confirmReject = taskId }),
        ]
        case .conflicted: [
            ("Fix Conflicts", true, { Task { await model.perform(.fixConflicts, on: taskId) } }),
            ("View Diff", false, { actions.reviewing = taskId }),
            ("Reject", false, { actions.confirmReject = taskId }),
        ]
        case .running, .queued, .waitingOnUser: [
            ("Stop", false, { Task { await model.perform(.stop, on: taskId) } }),
        ]
        case .error, .stopped, .done: [
            ("View Diff", false, { actions.reviewing = taskId }),
            ("Reject", false, { actions.confirmReject = taskId }),
        ]
        default: []
        }
        if !buttons.isEmpty {
            HStack(spacing: 0) {
                ForEach(Array(buttons.enumerated()), id: \.offset) { index, button in
                    if index > 0 { Divider().frame(height: 22) }
                    Button(action: button.2) {
                        Text(button.0)
                            .fontWeight(button.1 ? .semibold : .regular)
                            .foregroundStyle(button.0 == "Reject" || button.0 == "Stop" ? Color.red : Theme.link)
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                }
            }
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
        }
    }

    private func handle(_ action: MessageRow.BubbleAction) {
        switch action {
        case .viewDiff(let id): actions.reviewing = id
        case .merge(let id): actions.mergeRequested = id
        case .fixConflicts(let id): Task { await model.perform(.fixConflicts, on: id) }
        case .openTask: break // already here
        case .reply(let text, let taskId): Task { await model.send(text, toTask: taskId) }
        }
    }
}
