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

    /// Called when a task starts running, so the app can open its window.
    @ObservationIgnored var onTaskStarted: ((TaskInfo) -> Void)?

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

    /// Runs `npm run dev` in server/, through a login shell so the same
    /// Node (e.g. from nvm) and environment as your Terminal are used.
    func start() {
        guard let config, process == nil, !isRunning else { return }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/zsh")
        // -l (login) + -i (interactive) loads ~/.zprofile and ~/.zshrc, where
        // nvm/Homebrew put `npm` on the PATH. `exec` replaces the shell with npm,
        // so stopping this process stops npm (and npm passes the signal on).
        process.arguments = ["-lic", "exec npm run dev"]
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
            appendLog("$ npm run dev   (in \(config.serverDir.path))\n")
            try process.run()
            self.process = process
            state = .starting
        } catch {
            appendLog("Couldn't start the server: \(error.localizedDescription)\n")
        }
    }

    /// Stops the server this app started. Agents get stopped by the server's
    /// own shutdown handler (it receives SIGTERM, like Ctrl+C in Terminal).
    func stop() {
        guard let process, process.isRunning else { return }
        state = .stopping
        process.terminate() // SIGTERM
        // If it hasn't exited after 6s, make sure: SIGTERM whatever is still
        // listening on our port (npm's child, if npm didn't forward the signal).
        let port = config?.port
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(6))
            guard let self, self.state == .stopping, let port else { return }
            self.appendLog("Server didn't stop in time; sending SIGTERM to the process on port \(port).\n")
            Self.terminateListener(onPort: port)
        }
    }

    func restart() {
        guard process != nil else { return }
        Task {
            stop()
            while process != nil { try? await Task.sleep(for: .milliseconds(200)) }
            start()
        }
    }

    private func processEnded(code: Int32) {
        process?.standardOutput.flatMap { $0 as? Pipe }?.fileHandleForReading.readabilityHandler = nil
        process = nil
        appendLog("— server exited (code \(code)) —\n")
        state = .stopped
        clearTasks()
    }

    /// `lsof -t` prints just the PIDs listening on the port.
    private static func terminateListener(onPort port: Int) {
        let lsof = Process()
        lsof.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        lsof.arguments = ["-t", "-iTCP:\(port)", "-sTCP:LISTEN"]
        let out = Pipe()
        lsof.standardOutput = out
        try? lsof.run()
        lsof.waitUntilExit()
        let pids = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        for pid in pids.split(whereSeparator: \.isNewline).compactMap({ Int32($0) }) {
            kill(pid, SIGTERM)
        }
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
            let previous = tasksById[task.id]
            if task.isActive {
                tasksById[task.id] = task
            } else {
                tasksById[task.id] = nil
                progress[task.id] = nil // finished: its last step is stale now
            }
            publishTasks()
            // A run just began (new task, follow-up, or Fix conflicts).
            if task.status == "running", previous?.status != "running" { onTaskStarted?(task) }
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
