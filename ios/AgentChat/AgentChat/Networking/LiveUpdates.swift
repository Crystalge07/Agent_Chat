//
//  LiveUpdates.swift
//  AgentChat
//
//  Keeps one WebSocket open to the server's /ws while the app is in the
//  foreground, and hands every event to a callback. REST is for *doing*
//  things; this socket is only for *hearing about* changes (new bubbles,
//  task status, live progress).
//
//  If the connection drops (Wi-Fi blip, server restart), it reconnects with
//  a growing delay (1s, 2s, 4s… up to 30s) so it doesn't hammer the server.
//

import Foundation

@MainActor
final class LiveUpdates {
    private var socket: URLSessionWebSocketTask?
    private var reconnectDelay: Duration = .seconds(1)
    private var shouldRun = false
    private var client: APIClient?
    private let onEvent: (ServerEvent) -> Void
    private let onConnectedChange: (Bool) -> Void

    init(onEvent: @escaping (ServerEvent) -> Void, onConnectedChange: @escaping (Bool) -> Void) {
        self.onEvent = onEvent
        self.onConnectedChange = onConnectedChange
    }

    func start(with client: APIClient) {
        self.client = client
        shouldRun = true
        connect()
    }

    func stop() {
        shouldRun = false
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        onConnectedChange(false)
    }

    private func connect() {
        guard shouldRun, let client, let url = client.webSocketURL else { return }
        var request = URLRequest(url: url)
        // Same bearer token as REST; the server checks it before upgrading.
        request.setValue("Bearer \(client.token)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: request)
        socket = task
        task.resume()
        receiveLoop(task)
    }

    /// Reads messages one at a time, forever, until the socket fails.
    private func receiveLoop(_ task: URLSessionWebSocketTask) {
        // `Task { }` starts async work. It inherits the main actor from this
        // class, so the callbacks below run on the main thread (safe for UI state).
        Task {
            do {
                while true {
                    let message = try await task.receive()
                    reconnectDelay = .seconds(1)
                    onConnectedChange(true)
                    let data: Data? = switch message {
                    case .string(let text): text.data(using: .utf8)
                    case .data(let data): data
                    @unknown default: nil
                    }
                    if let data, let event = ServerEvent.decode(data) { onEvent(event) }
                }
            } catch {
                guard socket === task else { return } // replaced or stopped on purpose
                onConnectedChange(false)
                scheduleReconnect()
            }
        }
    }

    private func scheduleReconnect() {
        guard shouldRun else { return }
        let delay = reconnectDelay
        reconnectDelay = min(reconnectDelay * 2, .seconds(30))
        Task {
            try? await Task.sleep(for: delay)
            connect()
        }
    }
}
