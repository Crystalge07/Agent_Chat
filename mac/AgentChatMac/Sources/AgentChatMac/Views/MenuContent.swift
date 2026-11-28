//
//  MenuContent.swift
//  AgentChatMac
//
//  What you see when you click the menu-bar icon:
//
//    ● Server running · port 3000
//    Stop Server / Restart Server
//    ─────────
//    Working now
//      Claude · Fix takeoff bug (Hope Drone)        → opens its live window
//    ─────────
//    Connect iPhone…  ·  Server Log  ·  Open Task Windows Automatically
//    Choose AgentChat Folder…  ·  Quit
//
//  The menu style re-builds this view each time the menu opens, so it always
//  shows current state.
//

import AppKit
import SwiftUI

struct MenuContent: View {
    let controller: ServerController
    let windows: WindowManager
    @AppStorage(AppSettings.autoOpenTaskWindows) private var autoOpen = true

    var body: some View {
        // Status line (disabled = shown as plain text in a menu).
        Text(statusLine)
        if let error = controller.configError ?? controller.apiError {
            Text(error)
        }

        serverButtons

        Divider()

        if controller.isRunning {
            if controller.activeTasks.isEmpty {
                Text("No agents working")
            } else {
                Section("Working now") {
                    ForEach(controller.activeTasks) { task in
                        Button("\(task.agentName) · \(task.title) (\(controller.repoNames[task.repoId] ?? task.repoId))\(suffix(task))") {
                            if let config = controller.config {
                                windows.openTask(task, repoName: controller.repoNames[task.repoId], logsDir: config.logsDir)
                            }
                        }
                    }
                }
            }
            Divider()
        }

        Button("Connect iPhone…") { windows.openPairing(config: controller.config) }
            .disabled(controller.config?.authToken == nil)
        Button("Server Log") { windows.openServerLog(controller: controller) }
        Toggle("Open Task Windows Automatically", isOn: $autoOpen)

        Divider()

        Button("Choose AgentChat Folder…", action: chooseFolder)
        if let dir = controller.config?.projectDir {
            Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([dir]) }
        }
        Button("Quit AgentChat") {
            controller.shutdown()
            NSApp.terminate(nil)
        }
        .keyboardShortcut("q")
    }

    @ViewBuilder
    private var serverButtons: some View {
        switch controller.state {
        case .stopped:
            Button("Start Server") { controller.start() }
                .disabled(controller.config == nil)
                .keyboardShortcut("s")
        case .starting, .stopping:
            Button("Please wait…") {}.disabled(true)
        case .running(startedByApp: true):
            Button("Stop Server") { controller.stop() }
            Button("Restart Server") { controller.restart() }
        case .running(startedByApp: false):
            // We didn't start it, so we don't own the process: stop it where it runs.
            Text("Started in Terminal. Stop it there with Ctrl+C.")
        }
    }

    private var statusLine: String {
        let port = controller.config.map { " · port \($0.port)" } ?? ""
        switch controller.state {
        case .stopped: return "○ Server stopped"
        case .starting: return "◐ Server starting…"
        case .running: return "● Server running\(port)"
        case .stopping: return "◐ Server stopping…"
        }
    }

    private func suffix(_ task: TaskInfo) -> String {
        switch task.status {
        case "waiting_on_user": " · needs you"
        case "queued": " · queued"
        default: ""
        }
    }

    /// NSOpenPanel = the standard macOS "choose a folder" dialog.
    private func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.message = "Choose the agentchat folder (the one with server/ and PRD.md)."
        NSApp.activate()
        guard panel.runModal() == .OK, let url = panel.url else { return }
        if ProjectLocator.isProject(url) {
            controller.chooseProjectFolder(url)
        } else {
            let alert = NSAlert()
            alert.messageText = "That isn't the AgentChat folder"
            alert.informativeText = "Pick the folder that contains server/package.json and PRD.md."
            alert.runModal()
        }
    }
}

enum AppSettings {
    static let autoOpenTaskWindows = "autoOpenTaskWindows"
}
