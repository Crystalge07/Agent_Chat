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
//  Look: the iPhone app's style (DESIGN.md), not stock macOS. A big bold
//  title like "Agents", grey grouped background, white rounded cards, and
//  agent rows that look like the conversation list.
//

import AppKit
import SwiftUI

struct ControlWindowView: View {
    let controller: ServerController
    let windows: WindowManager
    @AppStorage(AppSettings.autoOpenTaskWindows) private var autoOpen = true

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header
                serverCard
                tasksSection
                settingsSection
                footer
            }
            .padding(Theme.windowPadding)
            // Room for the traffic-light buttons: the title bar is transparent
            // and the content runs underneath it (see WindowManager).
            .padding(.top, 12)
        }
        .background(Theme.groupedBackground)
        .frame(minWidth: 440, minHeight: 420)
    }

    // MARK: - Header ("AgentChat" + server status)

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            // Same weight as the iPhone's large "Agents" title, Mac-sized.
            Text("AgentChat").font(.system(size: 28, weight: .bold))
            StatusLine(text: statusText, color: statusColor)
        }
        .padding(.leading, 4)
    }

    // MARK: - Server card

    private var serverCard: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Image(systemName: "server.rack")
                        .font(.system(size: 15))
                        .foregroundStyle(.white)
                        .frame(width: Theme.avatarRow, height: Theme.avatarRow)
                        // Blue when running, grey otherwise: an "app icon" for the server.
                        .background(controller.isRunning ? Theme.accent : Color.gray, in: Circle())
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Server").font(.headline)
                        if let dir = controller.config?.projectDir {
                            Text(dir.path)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle) // keep the end of the path ("…/agentchat")
                                .textSelection(.enabled)
                        } else {
                            Text("No AgentChat folder chosen").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                if let error = controller.configError ?? controller.apiError {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
                serverButtons
            }
            .padding(14)
        }
    }

    @ViewBuilder
    private var serverButtons: some View {
        HStack(spacing: 8) {
            switch controller.state {
            case .stopped:
                Button("Start Server") { controller.start() }
                    .buttonStyle(.pill(.filled))
                    .disabled(controller.config == nil)
            case .starting, .stopping:
                ProgressView().controlSize(.small)
                Text("Please wait…").font(.footnote).foregroundStyle(.secondary)
            case .running(startedByApp: true):
                Button("Restart") { controller.restart() }.buttonStyle(.pill(.tinted))
                Button("Stop") { controller.stop() }.buttonStyle(.pill(.destructive))
            case .running(startedByApp: false):
                // We didn't start it, so we don't own the process.
                Text("Started in Terminal. Stop it there with Ctrl+C.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button("Choose Folder…") { FolderPicker.choose(controller: controller) }
                .buttonStyle(.pill(.plain))
        }
    }

    // MARK: - Working now (looks like the conversation list)

    private var tasksSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionTitle(text: "Working now")
            Card {
                if !controller.isRunning {
                    emptyRow("Start the server to see what your agents are doing.")
                } else if controller.activeTasks.isEmpty {
                    emptyRow("No agents working.")
                } else {
                    // `enumerated()` gives each task its position, so we can
                    // skip the separator under the last row.
                    ForEach(Array(controller.activeTasks.enumerated()), id: \.element.id) { index, task in
                        taskRow(task)
                        if index < controller.activeTasks.count - 1 {
                            RowSeparator(inset: 14 + Theme.avatarRow + 10)
                        }
                    }
                }
            }
        }
    }

    private func taskRow(_ task: TaskInfo) -> some View {
        let repo = controller.repoNames[task.repoId] ?? task.repoId
        let status = task.statusLabel
        return Button {
            if let config = controller.config {
                windows.openTask(task, repoName: controller.repoNames[task.repoId], logsDir: config.logsDir)
            }
        } label: {
            HStack(spacing: 10) {
                Avatar(initials: Avatar.agentInitials(task.activeAgent))
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Text(repo).font(.headline).lineLimit(1)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                    // "Claude: Fix takeoff bug", like the list's "Agent: last message" preview.
                    Text("\(task.agentName): \(task.title)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    // What it's doing this second ("$ pytest -q"), from the
                    // live task.progress events. Absent until the first step.
                    if let step = controller.progress[task.id] {
                        Text(step).font(Theme.code).foregroundStyle(.secondary).lineLimit(1)
                    }
                    StatusLine(text: status.text, color: status.color)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .contentShape(Rectangle()) // whole row clickable, not just the text
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the live window for this task")
    }

    private func emptyRow(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .padding(14)
    }

    // MARK: - iPhone + settings

    private var settingsSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionTitle(text: "iPhone & windows")
            Card {
                settingsRow(icon: "iphone", title: "Connect iPhone", detail: "Scan a QR code with the iPhone Camera") {
                    windows.openPairing(config: controller.config)
                }
                .disabled(controller.config?.authToken == nil)
                RowSeparator(inset: 14 + 28 + 10)
                settingsRow(icon: "text.alignleft", title: "Server Log", detail: "What the server is printing") {
                    windows.openServerLog(controller: controller)
                }
                RowSeparator(inset: 14 + 28 + 10)
                HStack(spacing: 10) {
                    rowIcon("macwindow.on.rectangle")
                    Text("Open a live window when an agent starts")
                        .font(.subheadline)
                    Spacer()
                    Toggle("", isOn: $autoOpen)
                        .toggleStyle(.switch) // the iOS-style switch, not a checkbox
                        .tint(Theme.accent) // our blue when on, like the iPhone app
                        .labelsHidden()
                        .controlSize(.small)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            }
        }
    }

    private func settingsRow(icon: String, title: String, detail: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                rowIcon(icon)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.subheadline).foregroundStyle(.primary)
                    Text(detail).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// The small rounded-square icon at the start of a settings row (iOS Settings style).
    private func rowIcon(_ systemName: String) -> some View {
        Image(systemName: systemName)
            .font(.system(size: 13))
            .foregroundStyle(.white)
            .frame(width: 28, height: 28)
            .background(Theme.accent, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
    }

    // MARK: - Footer

    private var footer: some View {
        HStack(alignment: .firstTextBaseline) {
            Text("Closing this window keeps AgentChat running. Open it again from Spotlight.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Spacer()
            // A menu-bar app has no app menu, so ⌘Q wouldn't work here:
            // give it a real Quit button. Quitting also stops a server we started.
            Button("Quit") {
                controller.shutdown()
                NSApp.terminate(nil)
            }
            .buttonStyle(.pill(.destructive))
        }
        .padding(.horizontal, 4)
    }

    // MARK: - Status text

    private var statusText: String {
        switch controller.state {
        case .stopped: "Server stopped"
        case .starting: "Server starting…"
        case .running: "Server running · port \(controller.config?.port ?? 3000)"
        case .stopping: "Server stopping…"
        }
    }

    /// Muted DESIGN.md dot colors; no dot when stopped (like "idle" on iOS).
    private var statusColor: Color? {
        switch controller.state {
        case .stopped: nil
        case .starting, .stopping: Theme.statusNeedsYou
        case .running: Theme.statusReady
        }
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
