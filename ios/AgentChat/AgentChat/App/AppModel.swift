//
//  AppModel.swift
//  AgentChat
//
//  The app's single source of truth: repos, tasks, chat messages and live
//  progress, kept up to date by REST calls + WebSocket events.
//
//  `@Observable` (iOS 17's Observation framework): SwiftUI views that read a
//  property of this object automatically re-render when that property
//  changes. No @Published or ObservableObject needed.
//
//  `@MainActor`: all of this state is touched by the UI, so it lives on the
//  main thread. The compiler enforces that.
//

import Foundation
import Observation
import SwiftUI
import WidgetKit

@MainActor
@Observable
final class AppModel {
    // MARK: Settings

    var serverURL: String = UserDefaults.standard.string(forKey: SettingsKeys.serverURL) ?? "" {
        didSet { UserDefaults.standard.set(serverURL, forKey: SettingsKeys.serverURL) }
    }
    var token: String = Keychain.readToken() ?? "" {
        didSet { Keychain.saveToken(token) }
    }
    var isConfigured: Bool { client != nil }
    var client: APIClient? {
        guard let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme != nil, !token.isEmpty else { return nil }
        return APIClient(baseURL: url, token: token)
    }

    // MARK: Data

    var repos: [Repo] = []
    var tasks: [String: AgentTask] = [:] // by task id
    var repoMessages: [String: [ChatMessage]] = [:] // by repo id (chat view, no progress)
    var taskMessages: [String: [ChatMessage]] = [:] // by task id (detail view, incl. progress)
    var liveProgress: [String: String] = [:] // task id → "Running pytest…"
    var cloneProgress: [String: ServerEvent.CloneProgress] = [:] // clone id → latest progress
    var isLive = false // WebSocket connected
    var lastError: String?

    // MARK: Navigation (deep links: agentchat://task/<id>)

    var path = NavigationPath()

    // MARK: Pairing (agentchat://pair?url=…&token=…, from the Mac app's QR code)

    /// A scanned pairing link waiting for me to tap "Connect". nil = none.
    var pendingPairing: PairingRequest?

    /// Saves the server URL + token from a confirmed pairing link (the same
    /// as typing them into Settings), then reconnects.
    func acceptPairing(_ request: PairingRequest) async {
        pendingPairing = nil
        serverURL = request.serverURL
        token = request.token // didSet stores it in the Keychain
        await connect()
    }

    /// Where a NavigationLink can go. `Hashable` so it can sit in a NavigationPath.
    enum Route: Hashable {
        case repo(String)
        case task(String)
    }

    // MARK: Local-only state (unread + mute)

    private(set) var lastRead: [String: Double] = UserDefaults.standard.dictionary(forKey: SettingsKeys.lastRead) as? [String: Double] ?? [:]
    private(set) var muted: Set<String> = Set(UserDefaults.standard.stringArray(forKey: SettingsKeys.muted) ?? [])

    // `@ObservationIgnored`: internal plumbing, no view should re-render on it.
    @ObservationIgnored private var live: LiveUpdates?
    @ObservationIgnored private var repoRefresh: Task<Void, Never>?
    @ObservationIgnored let liveActivities = LiveActivityController()

    init() {
        live = LiveUpdates(
            onEvent: { [weak self] event in self?.handle(event) },
            onConnectedChange: { [weak self] connected in self?.connectionChanged(connected) }
        )
    }

    /// The socket only carries events while it's open; there's no replay.
    /// So every time it (re)connects (app back from the background, Wi-Fi
    /// blip, server restart), reload whatever is on screen. Otherwise a
    /// result that arrived while the phone was locked would be missing from
    /// the open chat until you left it and came back.
    private func connectionChanged(_ connected: Bool) {
        let wasLive = isLive
        isLive = connected
        guard connected, !wasLive else { return }
        Task { await resyncLoadedViews() }
    }

    /// Re-fetches the repo list plus every chat and task we've loaded before.
    /// The keys of `repoMessages` / `taskMessages` are exactly the screens
    /// that have been opened, so nothing unseen is downloaded.
    func resyncLoadedViews() async {
        await refreshRepos()
        for repoId in repoMessages.keys { await loadMessages(repoId: repoId) }
        for taskId in taskMessages.keys { await loadTask(taskId) }
    }

    // MARK: - Lifecycle

    /// Called when the app comes to the foreground (and after Settings change).
    func connect() async {
        guard let client else { return }
        live?.stop()
        live?.start(with: client)
        await refreshRepos()
    }

    func disconnect() {
        live?.stop()
    }

    // MARK: - Loading

    func refreshRepos() async {
        guard let client else { return }
        do {
            repos = try await client.repos()
            lastError = nil
            WidgetSnapshot.save(repos: repos)
        } catch {
            lastError = error.localizedDescription
        }
    }

    func loadMessages(repoId: String) async {
        guard let client else { return }
        do {
            let page = try await client.repoMessages(repoId)
            repoMessages[repoId] = page.messages
            for task in page.tasks { tasks[task.id] = task }
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// Loads older messages above the oldest one shown (pull up to load more).
    func loadOlder(repoId: String) async {
        guard let client, let oldest = repoMessages[repoId]?.first else { return }
        guard let page = try? await client.repoMessages(repoId, before: oldest.createdAt), !page.messages.isEmpty else { return }
        repoMessages[repoId] = page.messages + (repoMessages[repoId] ?? [])
        for task in page.tasks { tasks[task.id] = task }
    }

    func loadTask(_ taskId: String) async {
        guard let client else { return }
        do {
            let detail = try await client.task(taskId)
            tasks[taskId] = detail.task
            taskMessages[taskId] = detail.messages
        } catch {
            lastError = error.localizedDescription
        }
    }

    // MARK: - Actions

    /// Sends a message in a repo chat (starts a new task). Returns false on failure.
    @discardableResult
    func send(_ text: String, toRepo repoId: String) async -> Bool {
        guard let client else { return false }
        do {
            let result = try await client.sendToRepo(repoId, text: text)
            insert(result.message)
            tasks[result.task.id] = result.task
            return true
        } catch {
            lastError = error.localizedDescription
            return false
        }
    }

    /// Sends a message inside a task (answer, follow-up, or handoff).
    @discardableResult
    func send(_ text: String, toTask taskId: String) async -> Bool {
        guard let client else { return false }
        do {
            let result = try await client.sendToTask(taskId, text: text)
            insert(result.message)
            tasks[result.task.id] = result.task
            return true
        } catch {
            lastError = error.localizedDescription
            return false
        }
    }

    /// Runs a task action (merge, reject, …), storing the updated task.
    @discardableResult
    func perform(_ action: TaskAction, on taskId: String) async -> Bool {
        guard let client else { return false }
        do {
            let task: AgentTask = switch action {
            case .merge: try await client.merge(taskId)
            case .reject: try await client.reject(taskId)
            case .fixConflicts: try await client.fixConflicts(taskId)
            case .stop: try await client.stop(taskId)
            }
            tasks[task.id] = task
            await refreshRepos()
            return true
        } catch {
            lastError = error.localizedDescription
            return false
        }
    }

    enum TaskAction { case merge, reject, fixConflicts, stop }

    // MARK: - Adding / removing repos

    /// Adds a repo and returns its id (or nil on failure, with lastError set).
    /// Progress for this clone arrives in `cloneProgress[cloneId]`.
    func addRepo(_ source: APIClient.RepoSource, cloneId: String) async -> String? {
        guard let client else { return nil }
        defer { cloneProgress[cloneId] = nil }
        do {
            let result = try await client.addRepo(source, cloneId: cloneId)
            await refreshRepos()
            return result.repoId
        } catch {
            lastError = error.localizedDescription
            return nil
        }
    }

    /// Removes a conversation. Returns an error message to show, or nil on
    /// success (e.g. the server refuses while an agent is working there).
    func removeRepo(_ repoId: String) async -> String? {
        guard let client else { return "Not connected" }
        do {
            try await client.removeRepo(repoId)
            repos.removeAll { $0.id == repoId }
            repoMessages[repoId] = nil
            await refreshRepos()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func stopAll() async {
        do { try await client?.stopAll() } catch { lastError = error.localizedDescription }
    }

    // MARK: - Unread + mute

    func markRead(_ repoId: String) {
        lastRead[repoId] = Date().timeIntervalSince1970 * 1000
        UserDefaults.standard.set(lastRead, forKey: SettingsKeys.lastRead)
    }

    func isUnread(_ repo: Repo) -> Bool {
        guard let last = repo.lastMessage, last.author != "me", !muted.contains(repo.id) else { return false }
        return last.createdAt > (lastRead[repo.id] ?? 0)
    }

    func toggleMute(_ repoId: String) {
        if muted.contains(repoId) { muted.remove(repoId) } else { muted.insert(repoId) }
        UserDefaults.standard.set(Array(muted), forKey: SettingsKeys.muted)
    }

    // MARK: - Deep links

    /// agentchat://task/<id> (from ntfy notifications, widgets, Live Activities).
    func open(_ url: URL) {
        guard url.scheme == "agentchat" else { return }
        if url.host() == "pair" {
            // Never apply a pairing link silently: any web page or message
            // could contain one, and it would point the app at a different
            // server. Park it here; AgentChatApp shows a confirm alert.
            pendingPairing = PairingRequest(url)
            return
        }
        guard url.host() == "task", let taskId = url.pathComponents.dropFirst().first else { return }
        var newPath = NavigationPath()
        if let repoId = tasks[taskId]?.repoId { newPath.append(Route.repo(repoId)) }
        newPath.append(Route.task(taskId))
        path = newPath
    }

    // MARK: - Live events

    private func handle(_ event: ServerEvent) {
        switch event {
        case .messageCreated(let message):
            insert(message)
            scheduleRepoRefresh()
        case .taskUpdated(let task):
            tasks[task.id] = task
            if !task.isActive { liveProgress[task.id] = nil }
            liveActivities.update(task: task, progress: liveProgress[task.id])
            scheduleRepoRefresh()
        case .taskProgress(let progress):
            liveProgress[progress.taskId] = progress.text
            if let task = tasks[progress.taskId] { liveActivities.update(task: task, progress: progress.text) }
        case .cloneProgress(let progress):
            cloneProgress[progress.cloneId] = progress
        case .reposChanged:
            scheduleRepoRefresh()
        case .other:
            break
        }
    }

    /// Adds a message to the lists it belongs in (skipping duplicates, since a
    /// message we sent arrives both in the REST response and over the socket).
    private func insert(_ message: ChatMessage) {
        if message.kind != .progress {
            var list = repoMessages[message.repoId] ?? []
            if !list.contains(where: { $0.id == message.id }) {
                list.append(message)
                repoMessages[message.repoId] = list
            }
        }
        if let taskId = message.taskId, var list = taskMessages[taskId], !list.contains(where: { $0.id == message.id }) {
            list.append(message)
            taskMessages[taskId] = list
        }
    }

    /// Many events arrive in bursts; refresh the repo list at most once per second.
    private func scheduleRepoRefresh() {
        repoRefresh?.cancel()
        repoRefresh = Task {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            await refreshRepos()
        }
    }
}

/// A parsed agentchat://pair?url=http://my-mac.local:3000&token=… link.
/// `nonisolated`: plain data, usable off the main actor (the project makes
/// types MainActor by default).
nonisolated struct PairingRequest: Equatable, Sendable {
    let serverURL: String
    let token: String

    /// Returns nil for anything malformed, so a bad link just does nothing.
    /// Only http(s) server URLs are accepted.
    init?(_ link: URL) {
        guard let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems,
              let rawURL = items.first(where: { $0.name == "url" })?.value,
              let token = items.first(where: { $0.name == "token" })?.value, !token.isEmpty,
              let server = URL(string: rawURL), ["http", "https"].contains(server.scheme ?? ""), server.host() != nil
        else { return nil }
        self.serverURL = rawURL
        self.token = token
    }
}
