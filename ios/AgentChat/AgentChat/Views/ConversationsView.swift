//
//  ConversationsView.swift
//  AgentChat
//
//  Home screen, "Agents" (DESIGN.md 4.1): one row per repo, like the
//  Messages app's conversation list. Also owns the NavigationStack, so deep
//  links can push Chat → Task from here.
//

import SwiftUI

struct ConversationsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var showSettings = false
    @State private var showNewTask = false

    var body: some View {
        // `@Bindable` makes a binding ($model.path) to a property of an
        // @Observable object we got from the environment.
        @Bindable var model = model
        NavigationStack(path: $model.path) {
            List {
                if !model.isConfigured {
                    setupPrompt
                } else if let error = model.lastError, model.repos.isEmpty {
                    ContentUnavailableView("Can't load repos", systemImage: "wifi.exclamationmark", description: Text(error))
                }
                ForEach(filteredRepos) { repo in
                    NavigationLink(value: AppModel.Route.repo(repo.id)) {
                        ConversationRow(repo: repo, unread: model.isUnread(repo), muted: model.muted.contains(repo.id))
                    }
                    .swipeActions(edge: .trailing) {
                        if let task = repo.statusTask, task.status == "running" || task.status == "queued" {
                            Button("Stop", role: .destructive) { Task { await model.perform(.stop, on: task.id) } }
                        }
                        Button(model.muted.contains(repo.id) ? "Unmute" : "Mute") { model.toggleMute(repo.id) }
                            .tint(.indigo)
                    }
                    .listRowInsets(EdgeInsets(top: 8, leading: 6, bottom: 8, trailing: Theme.screenPadding))
                    .alignmentGuide(.listRowSeparatorLeading) { _ in 6 + Theme.unreadDot + 6 + Theme.avatarList + 12 } // inset after the avatar
                }
            }
            .listStyle(.plain)
            .navigationTitle("Agents")
            .searchable(text: $search)
            .refreshable { await model.refreshRepos() }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu("Edit") {
                        Button("Settings", systemImage: "gear") { showSettings = true }
                        Button("Stop all agents", systemImage: "stop.circle", role: .destructive) { Task { await model.stopAll() } }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showNewTask = true } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("New task")
                        .disabled(model.repos.isEmpty)
                }
            }
            .navigationDestination(for: AppModel.Route.self) { route in
                switch route {
                case .repo(let id): ChatView(repoId: id)
                case .task(let id): TaskDetailView(taskId: id)
                }
            }
            .sheet(isPresented: $showSettings) { SettingsView() }
            .sheet(isPresented: $showNewTask) { NewTaskPicker() }
        }
    }

    private var filteredRepos: [Repo] {
        guard !search.isEmpty else { return model.repos }
        return model.repos.filter { $0.displayName.localizedCaseInsensitiveContains(search) || ($0.lastMessage?.text.localizedCaseInsensitiveContains(search) ?? false) }
    }

    private var setupPrompt: some View {
        VStack(spacing: 12) {
            ContentUnavailableView("Connect to your server", systemImage: "server.rack", description: Text("Add your server URL and token in Settings."))
            Button("Open Settings") { showSettings = true }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
        }
        .listRowSeparator(.hidden)
    }
}

/// One conversation row: unread dot · avatar · name/time · preview · status.
struct ConversationRow: View {
    let repo: Repo
    let unread: Bool
    let muted: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            Circle()
                .fill(unread ? Theme.accent : .clear)
                .frame(width: Theme.unreadDot, height: Theme.unreadDot)
                .padding(.top, 21)
                .accessibilityHidden(true)
            Avatar(initials: repo.initials)
                .padding(.trailing, 6)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text(repo.displayName).font(.headline).lineLimit(1)
                    if muted { Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(.secondary) }
                    Spacer()
                    if let last = repo.lastMessage {
                        Text(TimestampLabel.short(Date(timeIntervalSince1970: last.createdAt / 1000)))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                Text(preview)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                StatusLine(status: repo.status, startedAt: repo.statusTask?.startedAt)
                    .padding(.top, 2)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(repo.displayName)\(unread ? ", unread" : ""). \(preview)")
    }

    /// "Claude: Fixed the clamp…" or "You: …".
    private var preview: String {
        guard let last = repo.lastMessage else { return "No messages yet" }
        let who = last.author == "me" ? "You" : last.author == "system" ? "" : (Agent(rawValue: last.author)?.displayName ?? last.author)
        return who.isEmpty ? last.text : "\(who): \(last.text)"
    }
}

/// Compose button → pick a repo → open its chat.
struct NewTaskPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(model.repos) { repo in
                Button {
                    dismiss()
                    model.path.append(AppModel.Route.repo(repo.id))
                } label: {
                    HStack {
                        Avatar(initials: repo.initials, size: 36)
                        Text(repo.displayName).foregroundStyle(.primary)
                    }
                }
            }
            .navigationTitle("New Task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium])
    }
}
