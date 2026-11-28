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
    @State private var showNewConversation = false
    @State private var repoToDelete: Repo? // asks for confirmation before removing
    @State private var deleteError: String?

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
                } else if model.repos.isEmpty {
                    emptyPrompt
                }
                ForEach(filteredRepos) { repo in
                    NavigationLink(value: AppModel.Route.repo(repo.id)) {
                        ConversationRow(repo: repo, unread: model.isUnread(repo), muted: model.muted.contains(repo.id))
                    }
                    .swipeActions(edge: .trailing) {
                        // First button = what a full swipe does, like deleting a chat in Messages.
                        // It only asks; the confirmation below does the removing.
                        Button("Delete", systemImage: "trash", role: .destructive) { repoToDelete = repo }
                        Button(model.muted.contains(repo.id) ? "Unmute" : "Mute", systemImage: model.muted.contains(repo.id) ? "bell" : "bell.slash") { model.toggleMute(repo.id) }
                            .tint(.indigo)
                        if let task = repo.statusTask, task.status == "running" || task.status == "queued" {
                            Button("Stop", systemImage: "stop.circle") { Task { await model.perform(.stop, on: task.id) } }
                                .tint(.orange)
                        }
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
                    Button { showNewConversation = true } label: { Image(systemName: "square.and.pencil") }
                        .accessibilityLabel("New conversation")
                        .disabled(!model.isConfigured)
                }
            }
            .navigationDestination(for: AppModel.Route.self) { route in
                switch route {
                case .repo(let id): ChatView(repoId: id)
                case .task(let id): TaskDetailView(taskId: id)
                }
            }
            .sheet(isPresented: $showSettings) { SettingsView() }
            .sheet(isPresented: $showNewConversation) { NewConversationView() }
            .confirmationDialog(
                "Remove \(repoToDelete?.displayName ?? "this repo")?",
                isPresented: Binding(get: { repoToDelete != nil }, set: { if !$0 { repoToDelete = nil } }),
                titleVisibility: .visible,
                presenting: repoToDelete
            ) { repo in
                Button("Remove Conversation", role: .destructive) { Task { deleteError = await model.removeRepo(repo.id) } }
            } message: { _ in
                Text("It disappears from this list. Files on your Mac aren't deleted, and adding the repo again brings its history back.")
            }
            .alert("Couldn't remove it", isPresented: Binding(get: { deleteError != nil }, set: { if !$0 { deleteError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(deleteError ?? "")
            }
        }
    }

    private var filteredRepos: [Repo] {
        guard !search.isEmpty else { return model.repos }
        return model.repos.filter { $0.displayName.localizedCaseInsensitiveContains(search) || ($0.lastMessage?.text.localizedCaseInsensitiveContains(search) ?? false) }
    }

    /// Connected, but no repos yet: point at the compose button's sheet.
    private var emptyPrompt: some View {
        VStack(spacing: 12) {
            ContentUnavailableView("No conversations yet", systemImage: "bubble.left.and.bubble.right", description: Text("Pick a repo from GitHub or your Mac to start texting your agents."))
            Button("New Conversation") { showNewConversation = true }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
        }
        .listRowSeparator(.hidden)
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
