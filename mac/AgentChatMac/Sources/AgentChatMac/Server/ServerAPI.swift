//
//  ServerAPI.swift
//  AgentChatMac
//
//  The small slice of the server's API the menu-bar app uses: /health (is it
//  up?), /repos (names + what's running), and the /ws event stream (to notice
//  tasks starting and finishing). Same JSON as the iOS app decodes.
//

import Foundation

// MARK: - Models (subsets of the server's JSON; unknown fields are ignored)

struct RepoInfo: Decodable, Sendable {
    let id: String
    let displayName: String
    let statusTask: StatusTask?

    struct StatusTask: Decodable, Sendable {
        let id: String
        let title: String
        let status: String
        let activeAgent: String?
    }
}

struct TaskInfo: Decodable, Sendable, Identifiable, Equatable {
    let id: String
    let repoId: String
    let title: String
    let status: String // queued | running | waiting_on_user | in_review | …
    let activeAgent: String?

    /// An agent is working on it, or about to, or waiting on me.
    var isActive: Bool { ["queued", "running", "waiting_on_user"].contains(status) }

    var agentName: String {
        guard let agent = activeAgent, let first = agent.first else { return "Agent" }
        return first.uppercased() + agent.dropFirst()
    }
}

/// Events from /ws that the Mac app cares about.
enum ServerEvent: Sendable {
    case taskUpdated(TaskInfo)
    case reposChanged
    case other

    static func decode(_ data: Data) -> ServerEvent {
        struct Head: Decodable { let type: String }
        struct Body<T: Decodable>: Decodable { let data: T }
        let decoder = JSONDecoder()
        switch (try? decoder.decode(Head.self, from: data))?.type {
        case "task.updated":
            return (try? decoder.decode(Body<TaskInfo>.self, from: data)).map { .taskUpdated($0.data) } ?? .other
        case "repos.changed":
            return .reposChanged
        default:
            return .other
        }
    }
}

// MARK: - REST

struct ServerAPI: Sendable {
    let baseURL: URL
    let token: String?

    /// GET /health: no token needed. True if the server answered.
    func isHealthy() async -> Bool {
        var request = URLRequest(url: baseURL.appendingPathComponent("health"), timeoutInterval: 2)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
        return (response as? HTTPURLResponse)?.statusCode == 200
    }

    func repos() async throws -> [RepoInfo] {
        guard let token else { throw ConfigError("AUTH_TOKEN isn't set in server/.env.") }
        var request = URLRequest(url: baseURL.appendingPathComponent("repos"), timeoutInterval: 5)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw ConfigError("The server rejected the token in server/.env.") }
        return try JSONDecoder().decode([RepoInfo].self, from: data)
    }

    /// ws://… version of the base URL, path /ws.
    var webSocketURL: URL {
        var components = URLComponents(url: baseURL.appendingPathComponent("ws"), resolvingAgainstBaseURL: false)!
        components.scheme = baseURL.scheme == "https" ? "wss" : "ws"
        return components.url!
    }
}

// MARK: - Live events

/// Keeps a WebSocket open to /ws and calls `onEvent` for each event, on the
/// main actor. Reconnects with a growing delay if the server restarts.
@MainActor
final class LiveEvents {
    private var socket: URLSessionWebSocketTask?
    private var running = false
    private var delay: Duration = .seconds(1)
    private let onEvent: (ServerEvent) -> Void

    init(onEvent: @escaping (ServerEvent) -> Void) {
        self.onEvent = onEvent
    }

    func start(api: ServerAPI) {
        guard let token = api.token else { return }
        stop()
        running = true
        connect(url: api.webSocketURL, token: token)
    }

    func stop() {
        running = false
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
    }

    private func connect(url: URL, token: String) {
        guard running else { return }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: request)
        socket = task
        task.resume()
        // This Task inherits the main actor from the class, so onEvent runs on main.
        Task {
            do {
                while true {
                    let message = try await task.receive()
                    delay = .seconds(1)
                    let data: Data? = switch message {
                    case .string(let text): text.data(using: .utf8)
                    case .data(let data): data
                    @unknown default: nil
                    }
                    if let data { onEvent(ServerEvent.decode(data)) }
                }
            } catch {
                guard socket === task, running else { return }
                let wait = delay
                delay = min(delay * 2, .seconds(30))
                try? await Task.sleep(for: wait)
                connect(url: url, token: token)
            }
        }
    }
}
