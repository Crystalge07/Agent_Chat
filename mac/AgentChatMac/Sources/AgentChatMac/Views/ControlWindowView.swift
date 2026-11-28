//
//  ControlWindowView.swift
//  AgentChatMac
//
//  The app's main window: everything the menu-bar menu has, as a normal
//  window. It opens when you launch the app (and when you open it again from
//  Spotlight / Applications while it's running).
//
//  Why it exists: a menu-bar-only app shows nothing but a tiny icon, and on
//  a MacBook that icon can be hidden behind the camera notch, or switched
//  off in System Settings → Menu Bar. Then opening the app looks like it did
//  nothing. This window means opening it always shows something.
//

import AppKit
import SwiftUI

struct ControlWindowView: View {
    let controller: ServerController
    let windows: WindowManager
    @AppStorage(AppSettings.autoOpenTaskWindows) private var autoOpen = true

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            statusHeader
            serverButtons
            Divider()
            tasksSection
            Divider()
            HStack {
                Button("Connect iPhone…") { windows.openPairing(config: controller.config) }
                    .disabled(controller.config?.authToken == nil)
                Button("Server Log") { windows.openServerLog(controller: controller) }
                Spacer()
            }
            Toggle("Open a live window when an agent starts a task", isOn: $autoOpen)
            Spacer(minLength: 0)
            HStack {
                Text("Closing this window keeps AgentChat running. Open it again from Spotlight.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                // A menu-bar app has no app menu, so ⌘Q wouldn't work here:
                // give it a real Quit button. Quitting also stops a server we started.
                Button("Quit AgentChat") {
                    controller.shutdown()
                    NSApp.terminate(nil)
                }
            }
        }
        .padding(20)
        .frame(minWidth: 420, minHeight: 360, alignment: .topLeading)
    }

    private var statusHeader: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                // A colored dot is quicker to read than the words.
                Circle().fill(statusColor).frame(width: 10, height: 10)
                Text(statusText).font(.title3.bold())
            }
            if let dir = controller.config?.projectDir {
                Text(dir.path).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            }
            if let error = controller.configError ?? controller.apiError {
                Text(error).font(.callout).foregroundStyle(.red)
            }
        }
    }

    @ViewBuilder
    private var serverButtons: some View {
        HStack {
            switch controller.state {
            case .stopped:
                Button("Start Server") { controller.start() }
                    .buttonStyle(.borderedProminent)
                    .disabled(controller.config == nil)
            case .starting, .stopping:
                ProgressView().controlSize(.small)
                Text("Please wait…").foregroundStyle(.secondary)
            case .running(startedByApp: true):
                Button("Stop Server") { controller.stop() }
                Button("Restart Server") { controller.restart() }
            case .running(startedByApp: false):
                // We didn't start it, so we don't own the process.
                Text("Started in Terminal. Stop it there with Ctrl+C.").foregroundStyle(.secondary)
            }
            Spacer()
            Button("Choose AgentChat Folder…", action: chooseFolder)
        }
    }

    @ViewBuilder
    private var tasksSection: some View {
        Text("Working now").font(.headline)
        if !controller.isRunning {
            Text("Start the server to see what your agents are doing.").foregroundStyle(.secondary)
        } else if controller.activeTasks.isEmpty {
            Text("No agents working.").foregroundStyle(.secondary)
        } else {
            ForEach(controller.activeTasks) { task in
                Button {
                    if let config = controller.config {
                        windows.openTask(task, repoName: controller.repoNames[task.repoId], logsDir: config.logsDir)
                    }
                } label: {
                    // .plain + a full-width label = a clickable row, not a bordered button.
                    HStack {
                        Text("\(task.agentName) · \(task.title)").lineLimit(1)
                        Spacer()
                        Text(controller.repoNames[task.repoId] ?? task.repoId).foregroundStyle(.secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private var statusText: String {
        switch controller.state {
        case .stopped: "Server stopped"
        case .starting: "Server starting…"
        case .running: "Server running · port \(controller.config?.port ?? 3000)"
        case .stopping: "Server stopping…"
        }
    }

    private var statusColor: Color {
        switch controller.state {
        case .stopped: .secondary
        case .starting, .stopping: .orange
        case .running: .green
        }
    }

    private func chooseFolder() {
        FolderPicker.choose(controller: controller)
    }
}

/// The "choose the agentchat folder" dialog, shared by the menu and the window.
@MainActor
enum FolderPicker {
    static func choose(controller: ServerController) {
        // NSOpenPanel = the standard macOS "choose a folder" dialog.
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
