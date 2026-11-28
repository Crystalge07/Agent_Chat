//
//  APIClient.swift
//  AgentChat
//
//  Every REST call to the server (PRD API section), using URLSession +
//  async/await. Each method is one endpoint, so call sites read like
//  `try await api.merge(taskId)`.
//

import Foundation

// `nonisolated`: this project makes every type @MainActor by default
// (SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor). Plain data/networking types
// don't touch the UI, and Siri (App Intents) / ActivityKit use them off the
// main thread, so they opt out of that default.

/// An error the UI can show directly.
nonisolated struct APIError: LocalizedError, Sendable {
    let message: String
    var errorDescription: String? { message }
}

/// `struct` + `Sendable`: an immutable value that can be used from any
/// thread, including App Intents (Siri), which don't run on the main actor.
nonisolated struct APIClient: Sendable {
    let baseURL: URL
    let token: String

    /// Builds a client from what's saved in Settings, or nil if not set up yet.
    static func fromSettings() -> APIClient? {
        guard let raw = UserDefaults.standard.string(forKey: SettingsKeys.serverURL),
              let url = URL(string: raw.trimmingCharacters(in: .whitespaces)),
              url.scheme != nil,
              let token = Keychain.readToken(), !token.isEmpty
        else { return nil }
        return APIClient(baseURL: url, token: token)
    }

    // MARK: - Endpoints

    func health() async throws -> Bool {
        struct Health: Decodable { let ok: Bool }
        return try await request("GET", "health", as: Health.self).ok
    }

    func repos() async throws -> [Repo] {
        try await request("GET", "repos", as: [Repo].self)
    }

    // MARK: Adding / removing repos

    func githubRepos(query: String = "") async throws -> [GitHubRepo] {
        try await request("GET", "github/repos", query: query.isEmpty ? [] : [URLQueryItem(name: "q", value: query)], as: [GitHubRepo].self)
    }

    func localRepos() async throws -> [LocalRepo] {
        try await request("GET", "local-repos", as: [LocalRepo].self)
    }

    /// Where a new conversation's repo comes from.
    enum RepoSource: Sendable {
        case github(String) // "owner/name"
        case url(String)
        case path(String)
    }

    /// Adds a repo. Cloning can take minutes, so this waits much longer than
    /// other calls. `cloneId` tags the live progress events for this clone.
    func addRepo(_ source: RepoSource, cloneId: String) async throws -> AddRepoResult {
        var body = ["cloneId": cloneId]
        switch source {
        case .github(let name): body["github"] = name
        case .url(let url): body["url"] = url
        case .path(let path): body["path"] = path
        }
        return try await request("POST", "repos", body: body, timeout: 600, as: AddRepoResult.self)
    }

    /// Swipe to delete: hides the conversation. Nothing on disk is deleted.
    func removeRepo(_ repoId: String) async throws {
        struct Removed: Decodable { let removed: String }
        _ = try await request("DELETE", "repos/\(repoId)", as: Removed.self)
    }

    func repoMessages(_ repoId: String, before: Double? = nil) async throws -> RepoMessagesPage {
        var query = [URLQueryItem(name: "limit", value: "80")]
        if let before { query.append(URLQueryItem(name: "before", value: String(Int(before)))) }
        return try await request("GET", "repos/\(repoId)/messages", query: query, as: RepoMessagesPage.self)
    }

    func sendToRepo(_ repoId: String, text: String) async throws -> SendResult {
        try await request("POST", "repos/\(repoId)/messages", body: ["text": text], as: SendResult.self)
    }

    func task(_ taskId: String) async throws -> TaskDetail {
        try await request("GET", "tasks/\(taskId)", as: TaskDetail.self)
    }

    func sendToTask(_ taskId: String, text: String) async throws -> SendResult {
        try await request("POST", "tasks/\(taskId)/messages", body: ["text": text], as: SendResult.self)
    }

    func diff(_ taskId: String) async throws -> StructuredDiff {
        try await request("GET", "tasks/\(taskId)/diff", as: StructuredDiff.self)
    }

    func merge(_ taskId: String) async throws -> AgentTask {
        try await request("POST", "tasks/\(taskId)/merge", as: TaskEnvelope.self).task
    }

    func reject(_ taskId: String) async throws -> AgentTask {
        try await request("POST", "tasks/\(taskId)/reject", as: TaskEnvelope.self).task
    }

    func fixConflicts(_ taskId: String) async throws -> AgentTask {
        try await request("POST", "tasks/\(taskId)/fix-conflicts", as: TaskEnvelope.self).task
    }

    func stop(_ taskId: String) async throws -> AgentTask {
        try await request("POST", "tasks/\(taskId)/stop", as: TaskEnvelope.self).task
    }

    func stopAll() async throws {
        struct Stopped: Decodable { let stopped: Int }
        _ = try await request("POST", "stop-all", as: Stopped.self)
    }

    /// The WebSocket URL: http(s) → ws(s), same host, path /ws.
    var webSocketURL: URL? {
        var components = URLComponents(url: baseURL.appendingPathComponent("ws"), resolvingAgainstBaseURL: false)
        components?.scheme = baseURL.scheme == "https" ? "wss" : "ws"
        return components?.url
    }

    // MARK: - Plumbing

    /// One generic function for every call. `T: Decodable` means "any type
    /// we can decode from JSON", so callers pick the response type.
    private func request<T: Decodable>(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: [String: String]? = nil,
        timeout: TimeInterval = 30,
        as type: T.Type
    ) async throws -> T {
        var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)
        if !query.isEmpty { components?.queryItems = query }
        guard let url = components?.url else { throw APIError(message: "Bad server URL") }

        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch {
            throw APIError(message: "Can't reach the server. Is it running, and is your phone on the same Wi-Fi or Tailscale?")
        }

        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            // The server always sends { error, message? } on failure.
            let decoded = try? JSONDecoder().decode(ErrorBody.self, from: data)
            if status == 401 { throw APIError(message: "Wrong token. Check Settings.") }
            throw APIError(message: decoded?.message ?? decoded?.error ?? "Server error (\(status))")
        }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError(message: "Unexpected response from the server: \(error.localizedDescription)")
        }
    }
}

/// The server's error JSON: { "error": "task_error", "message": "..." }.
/// (Declared outside `request` because Swift doesn't allow types nested in generic functions.)
nonisolated private struct ErrorBody: Decodable {
    let error: String
    let message: String?
}

/// UserDefaults keys in one place so they can't be mistyped.
nonisolated enum SettingsKeys {
    static let serverURL = "serverURL"
    static let appearance = "appearance" // system | light | dark
    static let ntfyTopic = "ntfyTopic"
    static let lastRead = "lastReadByRepo" // [repoId: unix ms]
    static let muted = "mutedRepos" // [repoId]
}
