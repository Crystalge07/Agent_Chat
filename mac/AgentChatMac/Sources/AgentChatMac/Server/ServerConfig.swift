//
//  ServerConfig.swift
//  AgentChatMac
//
//  Where the AgentChat project lives on this Mac, and the few settings the
//  menu-bar app needs from server/.env: the port, the auth token (for the API
//  and the pairing QR code), and where task logs are written.
//
//  The app never writes .env and never prints the token. It only reads it.
//

import Foundation

struct ServerConfig: Sendable, Equatable {
    let projectDir: URL // …/agentchat
    let serverDir: URL // …/agentchat/server
    let port: Int
    let listenHost: String // HOST from .env ("::" = all interfaces)
    let authToken: String? // AUTH_TOKEN; nil if missing or still the placeholder
    let logsDir: URL // where logs/<taskId>.log files go

    /// How this Mac reaches its own server. "::" and "0.0.0.0" mean "every
    /// interface", so localhost works; a specific HOST (e.g. a Tailscale IP)
    /// must be used as-is, because the server isn't listening on localhost then.
    var localBaseURL: URL {
        let host: String
        switch listenHost {
        case "", "::", "0.0.0.0": host = "localhost"
        default: host = listenHost.contains(":") ? "[\(listenHost)]" : listenHost
        }
        return URL(string: "http://\(host):\(port)")!
    }

    /// Reads server/.env. Missing values fall back to the server's own defaults
    /// (see server/src/config.ts), so the app and server always agree.
    static func load(projectDir: URL) throws -> ServerConfig {
        let serverDir = projectDir.appendingPathComponent("server")
        guard FileManager.default.fileExists(atPath: serverDir.appendingPathComponent("package.json").path) else {
            throw ConfigError("\(projectDir.path) doesn't look like the AgentChat folder (no server/package.json).")
        }
        let env = DotEnv.read(serverDir.appendingPathComponent(".env"))
        let token = env["AUTH_TOKEN"].flatMap { $0.isEmpty || $0 == "replace-me" ? nil : $0 }
        // LOGS_DIR is relative to server/ (that's where the server runs from).
        let logsDir = URL(fileURLWithPath: env["LOGS_DIR"] ?? "../logs", relativeTo: serverDir).standardizedFileURL
        return ServerConfig(
            projectDir: projectDir,
            serverDir: serverDir,
            port: Int(env["PORT"] ?? "") ?? 3000,
            listenHost: env["HOST"] ?? "::",
            authToken: token,
            logsDir: logsDir
        )
    }
}

struct ConfigError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// A tiny .env reader: KEY=VALUE lines, `#` comments, optional quotes.
/// (Same rules as Node's --env-file for the simple values we use.)
enum DotEnv {
    static func read(_ url: URL) -> [String: String] {
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return [:] }
        var values: [String: String] = [:]
        for rawLine in text.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            guard !line.hasPrefix("#"), let eq = line.firstIndex(of: "=") else { continue }
            let key = line[..<eq].trimmingCharacters(in: .whitespaces)
            var value = line[line.index(after: eq)...].trimmingCharacters(in: .whitespaces)
            // Strip one pair of matching quotes: KEY="value" or KEY='value'.
            if value.count >= 2, let first = value.first, first == "\"" || first == "'", value.last == first {
                value = String(value.dropFirst().dropLast())
            }
            values[key] = value
        }
        return values
    }
}

/// Finds the AgentChat folder: the one you picked before, else by walking up
/// from where this app runs (it lives in agentchat/mac/), else ~/Downloads/agentchat.
enum ProjectLocator {
    private static let defaultsKey = "projectDir"

    static var saved: URL? {
        get { UserDefaults.standard.string(forKey: defaultsKey).map { URL(fileURLWithPath: $0) } }
        set { UserDefaults.standard.set(newValue?.path, forKey: defaultsKey) }
    }

    static func guess() -> URL? {
        if let saved, isProject(saved) { return saved }
        let starts = [
            URL(fileURLWithPath: FileManager.default.currentDirectoryPath),
            Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0]),
        ]
        for start in starts {
            var dir = start.standardizedFileURL
            // Walk up at most 8 levels (…/mac/AgentChatMac/.build/debug/AgentChatMac).
            for _ in 0..<8 {
                if isProject(dir) { return dir }
                dir.deleteLastPathComponent()
            }
        }
        let fallback = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Downloads/agentchat")
        return isProject(fallback) ? fallback : nil
    }

    static func isProject(_ dir: URL) -> Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: dir.appendingPathComponent("server/package.json").path)
            // mac/build-app.sh only exists in this repo, so a random Node
            // project with a server/ folder isn't mistaken for AgentChat.
            && fm.fileExists(atPath: dir.appendingPathComponent("mac/build-app.sh").path)
    }
}
