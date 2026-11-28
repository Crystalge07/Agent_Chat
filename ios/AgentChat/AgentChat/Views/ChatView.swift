//
//  ChatView.swift
//  AgentChat
//
//  One repo's conversation (DESIGN.md 4.2). My messages on the right,
//  agents' on the left, a task card under each message that started a task,
//  result cards with View Diff | Merge, and a typing indicator while an
//  agent works.
//

import SwiftUI

struct ChatView: View {
    let repoId: String
    @Environment(AppModel.self) private var model
    @State private var draft = ""
    @State private var actions = TaskActionState()
    @FocusState private var composerFocused: Bool
    @State private var conflictCount = 0 // bumps → warning haptic
    /// Set by swiping right on a bubble. While set, sending goes to that
    /// bubble's task instead of starting a new one.
    @State private var replyingTo: ReplyTarget?

    private var repo: Repo? { model.repos.first { $0.id == repoId } }
    private var messages: [ChatMessage] { model.repoMessages[repoId] ?? [] }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if messages.count >= 80 {
                        Button("Load earlier messages") { Task { await model.loadOlder(repoId: repoId) } }
                            .font(.footnote)
                            .padding(.vertical, 8)
                    }
                    ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                        row(index: index, message: message)
                            .transition(.move(edge: .bottom).combined(with: .opacity)) // slide up + fade, like Messages
                    }
                    ForEach(workingTasks) { task in
                        TypingIndicator(agentName: task.activeAgent, progress: model.liveProgress[task.id])
                            .padding(.top, 12)
                    }
                    Color.clear.frame(height: 8).id("bottom")
                }
                .padding(.horizontal, Theme.screenPadding)
                .animation(.easeOut(duration: 0.25), value: messages.count)
            }
            .defaultScrollAnchor(.bottom) // start at the newest message
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.count) {
                withAnimation { proxy.scrollTo("bottom", anchor: .bottom) }
                if messages.last?.meta?.conflict == true { conflictCount += 1 }
                model.markRead(repoId)
            }
            .safeAreaInset(edge: .bottom) {
                Composer(
                    text: $draft,
                    onSend: send,
                    focus: $composerFocused,
                    replyingTo: replyingTo,
                    onCancelReply: { replyingTo = nil }
                )
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) { header }
        }
        .toolbarBackground(.bar, for: .navigationBar)
        .task {
            await model.loadMessages(repoId: repoId)
            model.markRead(repoId)
        }
        .taskActions(actions, onKeepGoing: { composerFocused = true })
        .errorAlert()
        .sensoryFeedback(.warning, trigger: conflictCount)
    }

    /// Tasks in this repo with an agent working right now.
    private var workingTasks: [AgentTask] {
        model.tasks.values.filter { $0.repoId == repoId && $0.status == .running }.sorted { $0.createdAt < $1.createdAt }
    }

    // MARK: - Rows

    @ViewBuilder
    private func row(index: Int, message: ChatMessage) -> some View {
        let previous = index > 0 ? messages[index - 1] : nil
        let next = index + 1 < messages.count ? messages[index + 1] : nil
        let task = message.taskId.flatMap { model.tasks[$0] }

        // Timestamp separator when 15+ minutes passed since the previous bubble.
        if previous == nil || message.createdAt - (previous?.createdAt ?? 0) > 15 * 60 * 1000 {
            TimestampLabel(date: message.date).padding(.vertical, 8)
        }

        MessageRow(
            message: message,
            task: task,
            showSender: !message.isMine && previous?.author != message.author,
            showAvatar: !message.isMine && next?.author != message.author,
            onAction: handle
        )
        .swipeToReply(isEnabled: canReply(to: message, task: task)) {
            if let task { startReply(to: message, task: task) }
        }
        // 2pt between bubbles from the same sender, 12pt when the sender changes.
        .padding(.top, previous?.author == message.author ? 2 : 12)

        // The task card goes right under the message that started the task.
        if message.isMine, let task, isFirstMessage(message, of: task.id) {
            NavigationLink(value: AppModel.Route.task(task.id)) { TaskCard(task: task) }
                .buttonStyle(.plain)
                .padding(.top, 6)
                .padding(.leading, 40)
                .contextMenu {
                    // Long-press → Stop (PRD 4.8)
                    if task.isActive {
                        Button("Stop", systemImage: "stop.circle", role: .destructive) { Task { await model.perform(.stop, on: task.id) } }
                    }
                }
        }

        // "Read" receipt under my last message, once an agent has picked it up.
        if message.isMine, next == nil || index == lastMineIndex, task?.status != .queued, task != nil {
            HStack { Spacer(); TimestampLabel(date: message.date, prefix: "Read").fixedSize() }
                .padding(.top, 2)
        }
    }

    // MARK: - Sending + swipe-to-reply

    /// The composer's send button. With a reply target, the message goes to
    /// that task (same worktree/PR/Terminal window); otherwise it starts a
    /// new task, which is what a plain message in the repo chat means.
    private func send(_ text: String) async -> Bool {
        guard let target = replyingTo else {
            return await model.send(text, toRepo: repoId)
        }
        let sent = await model.send(text, toTask: target.taskId)
        if sent { replyingTo = nil } // keep the bar on failure so a retry goes to the same task
        return sent
    }

    /// Only real chat bubbles from a task that can still take messages.
    /// The server refuses messages to merged/rejected tasks (409), so don't
    /// offer the swipe there.
    private func canReply(to message: ChatMessage, task: AgentTask?) -> Bool {
        guard let task, task.status != .merged, task.status != .rejected else { return false }
        switch message.kind {
        case .text, .question, .result, .error, .prLink: return true
        case .system, .progress, .unknown: return false
        }
    }

    private func startReply(to message: ChatMessage, task: AgentTask) {
        replyingTo = ReplyTarget(
            taskId: task.id,
            who: message.isMine ? "yourself" : (message.agent?.displayName ?? message.author.capitalized),
            taskTitle: task.title,
            quote: message.text
        )
        composerFocused = true // open the keyboard, like iMessage
    }

    private var lastMineIndex: Int? { messages.lastIndex(where: \.isMine) }

    private func isFirstMessage(_ message: ChatMessage, of taskId: String) -> Bool {
        messages.first(where: { $0.taskId == taskId })?.id == message.id
    }

    private func handle(_ action: MessageRow.BubbleAction) {
        switch action {
        case .viewDiff(let id): actions.reviewing = id
        case .merge(let id): actions.mergeRequested = id
        case .fixConflicts(let id): Task { await model.perform(.fixConflicts, on: id) }
        case .openTask(let id): model.path.append(AppModel.Route.task(id))
        case .reply(let text, let taskId): Task { await model.send(text, toTask: taskId) }
        }
    }

    // MARK: - Header: avatar cluster + repo name

    private var header: some View {
        VStack(spacing: 1) {
            HStack(spacing: -6) {
                Avatar(initials: Agent.cursor.initials, logoAsset: Agent.cursor.logoAsset, size: 22)
                Avatar(initials: Agent.claude.initials, logoAsset: Agent.claude.logoAsset, size: 28).zIndex(1)
                Avatar(initials: Agent.codex.initials, logoAsset: Agent.codex.logoAsset, size: 22)
            }
            HStack(spacing: 2) {
                Text(repo?.displayName ?? repoId).font(.caption.weight(.medium))
                Image(systemName: "chevron.right").font(.system(size: 8, weight: .bold)).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(repo?.displayName ?? repoId)
    }
}
