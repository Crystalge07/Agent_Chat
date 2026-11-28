//
//  NewConversationView.swift
//  AgentChat
//
//  The compose button's sheet: pick a repo to start a conversation with.
//  Three sources, one search field:
//    - "Your GitHub repos": cloned onto the Mac (~/agentchat-repos) on tap
//    - "On this Mac": git checkouts the server found (~/code, ~/Downloads)
//    - "Paste URL": any clone URL
//  Repos that are already conversations just open their chat.
//
//  While a clone runs, a progress card shows git's live progress (sent by the
//  server over the WebSocket, tagged with a `cloneId` we pick here). When
//  it's done the sheet closes and the new chat opens, where the server has
//  already posted "Cloned · ready".
//

import SwiftUI

struct NewConversationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    @State private var search = ""
    @State private var githubRepos: [GitHubRepo] = []
    @State private var localRepos: [LocalRepo] = []
    @State private var githubError: String?
    @State private var localError: String?
    @State private var loading = true
    @State private var pastedURL = ""

    // The add in progress (nil when idle). Only one at a time.
    @State private var adding: Adding?

    struct Adding {
        let title: String // "hope-drone"
        let cloneId: String
    }

    var body: some View {
        NavigationStack {
            List {
                if let adding { progressCard(adding) }

                Section {
                    if loading && githubRepos.isEmpty {
                        loadingRow
                    } else if let githubError {
                        Text(githubError).font(.footnote).foregroundStyle(.secondary)
                    } else if filteredGitHub.isEmpty {
                        emptyRow
                    }
                    ForEach(filteredGitHub) { repo in
                        Button { open(.github(repo.fullName), title: repo.name, existingId: repo.repoId) } label: {
                            RepoPickerRow(title: repo.name, subtitle: githubSubtitle(repo), isPrivate: repo.private, added: repo.repoId != nil)
                        }
                    }
                } header: {
                    Text("Your GitHub repos")
                }

                Section {
                    if loading && localRepos.isEmpty {
                        loadingRow
                    } else if let localError {
                        Text(localError).font(.footnote).foregroundStyle(.secondary)
                    } else if filteredLocal.isEmpty {
                        emptyRow
                    }
                    ForEach(filteredLocal) { repo in
                        Button { open(.path(repo.path), title: repo.name, existingId: repo.repoId) } label: {
                            RepoPickerRow(title: repo.name, subtitle: tildify(repo.path), isPrivate: false, added: repo.repoId != nil)
                        }
                    }
                } header: {
                    Text("On this Mac")
                }

                Section {
                    HStack {
                        // Text(verbatim:) prompt: a URL in a plain string literal would
                        // be parsed as Markdown and become a tap-stealing link.
                        TextField("Clone URL", text: $pastedURL, prompt: Text(verbatim: "https://github.com/owner/repo"))
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit(addPastedURL)
                        Button("Add", action: addPastedURL)
                            .fontWeight(.semibold)
                            .disabled(pastedURL.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                } header: {
                    Text("Paste URL")
                } footer: {
                    Text("GitHub repos are cloned to ~/agentchat-repos on your Mac. If a copy already exists, it's used instead. Removing a conversation never deletes files.")
                }
            }
            .listStyle(.insetGrouped)
            .disabled(adding != nil) // one add at a time
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search repos")
            .refreshable { await load() }
            .navigationTitle("New Conversation")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(adding != nil) }
            }
            .task { await load() }
            .errorAlert()
        }
        // Don't let a swipe-down dismiss the sheet mid-clone.
        .interactiveDismissDisabled(adding != nil)
    }

    // MARK: - Loading + filtering

    private func load() async {
        guard let client = model.client else { return }
        loading = true
        // `async let` starts both requests at once; we await them together.
        async let github = client.githubRepos()
        async let local = client.localRepos()
        do { githubRepos = try await github; githubError = nil } catch { githubError = error.localizedDescription }
        do { localRepos = try await local; localError = nil } catch { localError = error.localizedDescription }
        loading = false
    }

    private var query: String { search.trimmingCharacters(in: .whitespaces).lowercased() }

    private var filteredGitHub: [GitHubRepo] {
        guard !query.isEmpty else { return githubRepos }
        return githubRepos.filter { $0.fullName.lowercased().contains(query) || ($0.description ?? "").lowercased().contains(query) }
    }

    private var filteredLocal: [LocalRepo] {
        guard !query.isEmpty else { return localRepos }
        return localRepos.filter { $0.path.lowercased().contains(query) }
    }

    // MARK: - Adding

    private func addPastedURL() {
        let url = pastedURL.trimmingCharacters(in: .whitespaces)
        guard !url.isEmpty else { return }
        let name = (url as NSString).lastPathComponent.replacingOccurrences(of: ".git", with: "")
        open(.url(url), title: name.isEmpty ? url : name, existingId: nil)
    }

    /// Opens an existing conversation, or adds the repo first.
    private func open(_ source: APIClient.RepoSource, title: String, existingId: String?) {
        if let existingId {
            finish(repoId: existingId)
            return
        }
        let cloneId = UUID().uuidString
        adding = Adding(title: title, cloneId: cloneId)
        Task {
            let repoId = await model.addRepo(source, cloneId: cloneId)
            adding = nil
            if let repoId { finish(repoId: repoId) }
        }
    }

    private func finish(repoId: String) {
        dismiss()
        model.path.append(AppModel.Route.repo(repoId))
    }

    // MARK: - Rows

    /// "Cloning hope-drone… Receiving objects 45%" with a real progress bar once
    /// git reports percentages (before that, an indeterminate spinner).
    private func progressCard(_ adding: Adding) -> some View {
        let progress = model.cloneProgress[adding.cloneId]
        return Section {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    if progress == nil { ProgressView() }
                    Text(progress == nil ? "Adding \(adding.title)…" : "Cloning \(adding.title)…").font(.headline)
                }
                if let progress {
                    ProgressView(value: Double(progress.percent), total: 100).tint(Theme.accent)
                    Text("\(progress.phase) · \(progress.percent)%").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .combine)
        }
    }

    private var loadingRow: some View {
        HStack { ProgressView(); Text("Loading…").foregroundStyle(.secondary) }
    }

    private var emptyRow: some View {
        Text(query.isEmpty ? "None found" : "No matches").foregroundStyle(.secondary)
    }

    private func githubSubtitle(_ repo: GitHubRepo) -> String {
        [repo.owner, repo.description].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// "/Users/me/code/x" → "~/code/x" (server paths, so match the common /Users/<name> prefix).
    private func tildify(_ path: String) -> String {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count >= 2, parts[0] == "Users" else { return path }
        return "~/" + parts.dropFirst(2).joined(separator: "/")
    }
}

/// Avatar + name + secondary line, with a lock for private repos and "Added"
/// for repos that already have a conversation.
private struct RepoPickerRow: View {
    let title: String
    let subtitle: String
    let isPrivate: Bool
    let added: Bool

    var body: some View {
        HStack(spacing: 12) {
            Avatar(initials: initials, size: 36)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(title).foregroundStyle(.primary).lineLimit(1)
                    if isPrivate {
                        Image(systemName: "lock.fill").font(.caption2).foregroundStyle(.secondary).accessibilityLabel("Private")
                    }
                }
                if !subtitle.isEmpty {
                    Text(subtitle).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if added {
                Text("Added").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(added ? "Opens the conversation" : "Adds this repo and opens a conversation")
    }

    /// "hope-drone" → "HD".
    private var initials: String {
        let words = title.split(whereSeparator: { $0 == "-" || $0 == "_" || $0 == " " || $0 == "." })
        return String(words.prefix(2).compactMap(\.first)).uppercased()
    }
}
