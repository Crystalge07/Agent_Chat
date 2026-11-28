//
//  ServerController.swift
//  AgentChatMac
//
//  Starts and stops the AgentChat server, watches whether it's up, and keeps
//  a live list of the tasks agents are working on (for the menu and the task
//  windows).
//
//  "Is it running?" is answered by the server itself (GET /health every 2s),
//  not by whether *we* started it. So a server you started in Terminal with
//  `npm run dev` shows up as running too. The app just won't stop that one,
//  because it doesn't own the process.
//

import AppKit
import Foundation
import Observation

@MainActor
@Observable
final class ServerController {
    enum State: Equatable {
        case stopped
        case starting
        case running(startedByApp: Bool)
        case stopping
    }

    // MARK: Observed state (the menu re-renders when these change)

    private(set) var state: State = .stopped
    private(set) var config: ServerConfig?
    private(set) var configError: String?
    private(set) var activeTasks: [TaskInfo] = [] // running / queued / waiting on me
    private(set) var repoNames: [String: String] = [:] // repo id → "Hope Drone"
    private(set) var progress: [String: String] = [:] // task id → latest step ("$ pytest -q")
    private(set) var apiError: String?
    private(set) var logLines: [String] = [] // output of the server we started

    var isRunning: Bool { if case .running = state { true } else { false } }


    // MARK: Plumbing

    @ObservationIgnored private var process: Process?
    @ObservationIgnored private var healthLoop: Task<Void, Never>?
    @ObservationIgnored private var live: LiveEvents?
    @ObservationIgnored private var tasksById: [String: TaskInfo] = [:]
    private static let maxLogLines = 1500

    init() {
        live = LiveEvents { [weak self] event in self?.handle(event) }
        reloadConfig()
        healthLoop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.checkHealth()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    var api: ServerAPI? {
        config.map { ServerAPI(baseURL: $0.localBaseURL, token: $0.authToken) }
    }

    /// Re-reads server/.env (e.g. after you picked a different folder).
    func reloadConfig() {
        guard let dir = ProjectLocator.guess() else {
            config = nil
            configError = "Couldn't find the AgentChat folder. Choose it from the menu."
            return
        }
        do {
            config = try ServerConfig.load(projectDir: dir)
            configError = config?.authToken == nil ? "AUTH_TOKEN isn't set in server/.env." : nil
        } catch {
            config = nil
            configError = error.localizedDescription
        }
    }

    func chooseProjectFolder(_ url: URL) {
        ProjectLocator.saved = url
        reloadConfig()
    }

    // MARK: - Start / stop

    /// Starts the server in server/ as ONE process: `node --import tsx …`.
    ///
    /// Why not `npm run dev`: that's three processes (npm → tsx watch →
    /// node), and the watcher restarts the server whenever a file changes.
    /// Stopping it cleanly from here was unreliable: a leftover watcher could
    /// keep a server running after "Stop". One process = Stop always stops.
    /// (For live-reload while coding, use `npm run dev` in Terminal.)
    ///
    /// It runs through a login shell so the same Node (e.g. from nvm) and
    /// PATH as your Terminal are used.
    func start() {
        guard let config, process == nil, !isRunning else { return }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/zsh")
        // -l (login) + -i (interactive) loads ~/.zprofile and ~/.zshrc, where
        // nvm/Homebrew put `node` on the PATH. `exec` replaces the shell with
        // node, so the process we hold IS the server: terminate() reaches it.
        // `--import tsx` lets node run the TypeScript directly (no build step),
        // and `--env-file=.env` loads server/.env, same as `npm run dev`.
        process.arguments = ["-lic", "exec node --import tsx --env-file=.env src/index.ts"]
        process.currentDirectoryURL = config.serverDir

        // stdout + stderr into one pipe, shown in the Server Log window.
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        process.standardInput = FileHandle.nullDevice
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            // Runs on a background thread: read here, then hop to the main actor.
            let data = handle.availableData
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
            Task { @MainActor in self?.appendLog(text) }
        }
        process.terminationHandler = { [weak self] finished in
            let code = finished.terminationStatus
            Task { @MainActor in self?.processEnded(code: code) }
        }

        do {
            appendLog("$ node --import tsx --env-file=.env src/index.ts   (in \(config.serverDir.path))\n")
            try process.run()
            self.process = process
            state = .starting
        } catch {
            appendLog("Couldn't start the server: \(error.localizedDescription)\n")
        }
    }

    /// Stops the server, whether this app started it or you did in Terminal
    /// (`npm run dev`). Agents get stopped by the server's own shutdown
    /// handler: it receives SIGTERM, the same as Ctrl+C.
    func stop() {
        guard let config, isRunning || process?.isRunning == true else { return }
        state = .stopping
        let port = config.port
        // Close our own live connection first: the server waits (up to 3s)
        // for open connections before it exits, and ours is one of them.
        live?.stop()
        if let process, process.isRunning {
            process.terminate() // SIGTERM to our own server
        } else {
            appendLog("Stopping the server on port \(port) (started outside the app)…\n")
            Self.signalServer(onPort: port, serverDir: config.serverDir, SIGTERM)
        }
        // Make sure: if it's still up after 8s, force it (SIGKILL); if even
        // that fails, stop saying "Stopping…" and show what's really there.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            guard let self, self.state == .stopping else { return }
            self.appendLog("The server didn't stop in time; forcing it.\n")
            Self.signalServer(onPort: port, serverDir: config.serverDir, SIGKILL)
            try? await Task.sleep(for: .seconds(4))
            if self.state == .stopping, let api = self.api, await api.isHealthy() {
                self.appendLog("Couldn't stop the server on port \(port).\n")
                self.state = .running(startedByApp: self.process?.isRunning == true)
            }
        }
    }

    /// Stop, wait until it's really down, then start again from the app.
    /// Works for a Terminal-started server too (it comes back app-owned).
    func restart() {
        Task {
            stop()
            for _ in 0..<100 where state != .stopped { // up to ~20s
                try? await Task.sleep(for: .milliseconds(200))
            }
            guard state == .stopped else { return }
            start()
        }
    }

    private func processEnded(code: Int32) {
        process?.standardOutput.flatMap { $0 as? Pipe }?.fileHandleForReading.readabilityHandler = nil
        process = nil
        appendLog("— server exited (code \(code)) —\n")
        state = .stopped
        live?.stop()
        clearTasks()
    }

    /// Sends `signal` to the server listening on `port` AND the processes that
    /// started it, if they're `npm run dev` / `tsx watch` for this server.
    /// Killing only the listener would leave `tsx watch` alive, and it starts
    /// a new server the next time a file changes: a "stopped" server that
    /// comes back by itself.
    private static func signalServer(onPort port: Int, serverDir: URL, _ signal: Int32) {
        for pid in run("/usr/sbin/lsof", ["-t", "-iTCP:\(port)", "-sTCP:LISTEN"]).split(whereSeparator: \.isNewline).compactMap({ Int32($0) }) {
            // The listener itself, then walk up its parents.
            var chain: [Int32] = [pid]
            var current = pid
            for _ in 0..<4 {
                let parts = run("/bin/ps", ["-o", "ppid=,command=", "-p", "\(current)"]).trimmingCharacters(in: .whitespaces)
                guard let space = parts.firstIndex(of: " "), let parent = Int32(parts[..<space]), parent > 1 else { break }
                let command = run("/bin/ps", ["-o", "command=", "-p", "\(parent)"])
                // Only our own launchers. Never a shell, Terminal, or anything else.
                let isOurs = (command.contains("tsx") && command.contains(serverDir.path)) || command.hasPrefix("npm run dev") || command.hasPrefix("npm exec")
                guard isOurs else { break }
                chain.append(parent)
                current = parent
            }
            // Top-down: the watcher/npm first, so nothing restarts the server
            // while it shuts down; then the server itself.
            for target in chain.reversed() { kill(target, signal) }
        }
    }

    /// Runs a small command and returns what it printed.
    private static func run(_ tool: String, _ arguments: [String]) -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = arguments
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return "" }
        process.waitUntilExit()
        return String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    }

    private func appendLog(_ text: String) {
        // Drop ANSI color codes ("\u{1B}[32m") so the log window shows plain text.
        let plain = text.replacingOccurrences(of: "\u{1B}\\[[0-9;]*m", with: "", options: .regularExpression)
        logLines.append(contentsOf: plain.split(separator: "\n", omittingEmptySubsequences: false).map(String.init).filter { !$0.isEmpty })
        if logLines.count > Self.maxLogLines { logLines.removeFirst(logLines.count - Self.maxLogLines) }
    }

    // MARK: - Health + live state

    private func checkHealth() async {
        guard let api else {
            state = .stopped
            return
        }
        let healthy = await api.isHealthy()
        let ownsProcess = process?.isRunning == true
        let wasRunning = isRunning

        switch (healthy, state) {
        case (true, .stopping): break // still shutting down
        case (true, _): state = .running(startedByApp: ownsProcess)
        case (false, .starting) where ownsProcess: break // still booting
        case (false, .stopping) where ownsProcess: break
        case (false, _): state = ownsProcess ? .starting : .stopped
        }

        if isRunning, !wasRunning {
            live?.start(api: api)
            await refreshTasks()
        } else if !isRunning, wasRunning {
            live?.stop()
            clearTasks()
        }
    }

    /// Loads the full picture: repo names (from /repos) and every active
    /// task (from /tasks/active). Replaces the list rather than merging, so
    /// a task that finished while the socket was down doesn't linger.
    /// After that, WebSocket events keep it current.
    func refreshTasks() async {
        guard let api else { return }
        do {
            let repos = try await api.repos()
            repoNames = Dictionary(uniqueKeysWithValues: repos.map { ($0.id, $0.displayName) })
            let active = try await api.activeTasks()
            apiError = nil
            tasksById = Dictionary(uniqueKeysWithValues: active.map { ($0.id, $0) })
            progress = progress.filter { tasksById[$0.key] != nil }
            publishTasks()
        } catch {
            apiError = error.localizedDescription
        }
    }

    private func handle(_ event: ServerEvent) {
        switch event {
        case .taskUpdated(let task):
            if task.isActive {
                tasksById[task.id] = task
            } else {
                tasksById[task.id] = nil
                progress[task.id] = nil // finished: its last step is stale now
            }
            publishTasks()
            // A run just began (new task, follow-up, or Fix conflicts).
            if repoNames[task.repoId] == nil { Task { await refreshTasks() } }
        case .taskProgress(let taskId, let text):
            // Only for tasks we're showing; the first line is enough for a row.
            if tasksById[taskId] != nil {
                progress[taskId] = text.split(separator: "\n").first.map(String.init) ?? text
            }
        case .reposChanged, .connected:
            Task { await refreshTasks() }
        case .other:
            break
        }
    }

    private func publishTasks() {
        // Oldest run first, so rows don't jump around as new tasks arrive.
        // Queued tasks (no startedAt yet) go last; ids break ties.
        activeTasks = tasksById.values.sorted {
            let a = $0.startedAt ?? .infinity, b = $1.startedAt ?? .infinity
            return a != b ? a < b : $0.id < $1.id
        }
    }

    private func clearTasks() {
        tasksById = [:]
        activeTasks = []
        progress = [:]
    }

    /// Called when the app quits: don't leave a server we started running.
    func shutdown() {
        healthLoop?.cancel()
        live?.stop()
        process?.terminate()
    }
}
