//
//  WindowManager.swift
//  AgentChatMac
//
//  Opens the app's windows: one per task (live log), plus Pairing and
//  Server Log. Done with AppKit (NSWindow + NSHostingView) rather than
//  SwiftUI scenes, because a menu-bar app often needs to open a window
//  with no SwiftUI view on screen (e.g. "a task just started" while the menu
//  is closed), and SwiftUI's openWindow only works from inside a view.
//

import AppKit
import SwiftUI

@MainActor
final class WindowManager: NSObject, NSWindowDelegate {
    private var taskWindows: [String: NSWindow] = [:] // task id → its window
    private var singletons: [String: NSWindow] = [:] // "pair", "serverLog"

    /// Opens (or brings forward) the live log window for a task.
    /// A follow-up on the same task reuses its window, like the PRD's demo mode.
    func openTask(_ task: TaskInfo, repoName: String?, logsDir: URL) {
        if let window = taskWindows[task.id] {
            bringForward(window)
            return
        }
        let repo = repoName ?? task.repoId
        let reader = TaskLogReader(taskId: task.id, logsDir: logsDir)
        let view = TaskLogView(reader: reader, title: task.title, repoName: repo, agent: task.activeAgent, agentName: task.agentName)
        let window = makeWindow(title: "\(repo) · \(task.agentName) · \(task.title)", size: NSSize(width: 640, height: 460), content: view)
        // Cascade: each new task window is offset from the last, so parallel
        // tasks don't stack exactly on top of each other.
        if let last = taskWindows.values.first {
            window.setFrameTopLeftPoint(NSPoint(x: last.frame.minX + 28, y: last.frame.maxY - 28))
        } else {
            window.center()
        }
        window.identifier = NSUserInterfaceItemIdentifier("task:\(task.id)")
        taskWindows[task.id] = window
        bringForward(window)
    }

    /// The main control window (status, start/stop, tasks, pairing).
    func openMain(controller: ServerController) {
        openSingleton("main", title: "AgentChat", size: NSSize(width: 460, height: 400), content: ControlWindowView(controller: controller, windows: self))
    }

    func openPairing(config: ServerConfig?) {
        openSingleton("pair", title: "Connect iPhone", size: NSSize(width: 500, height: 520), content: PairingView(config: config))
    }

    func openServerLog(controller: ServerController) {
        openSingleton("serverLog", title: "AgentChat Server Log", size: NSSize(width: 720, height: 420), content: ServerLogView(controller: controller))
    }

    // MARK: - Helpers

    private func openSingleton(_ key: String, title: String, size: NSSize, content: some View) {
        if let window = singletons[key] {
            bringForward(window)
            return
        }
        let window = makeWindow(title: title, size: size, content: content)
        window.identifier = NSUserInterfaceItemIdentifier(key)
        window.center()
        singletons[key] = window
        bringForward(window)
    }

    private func makeWindow(title: String, size: NSSize, content: some View) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = title
        // iPhone-app look: no grey macOS title bar strip. The title bar turns
        // transparent and the SwiftUI content runs underneath it, so each
        // window's own background (grey grouped, or white chat) fills the
        // whole window. The title stays set for Mission Control / the Window menu.
        window.styleMask.insert(.fullSizeContentView)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.isMovableByWindowBackground = true // drag from any empty spot, since there's no title bar strip
        window.contentView = NSHostingView(rootView: content)
        // We keep our own reference (the dictionaries); don't let AppKit free it
        // on close too, or we'd hold a dangling window.
        window.isReleasedWhenClosed = false
        window.delegate = self
        return window
    }

    /// A menu-bar app isn't "active" by default, so its windows would open
    /// behind whatever you're using. Activate first, then show.
    private func bringForward(_ window: NSWindow) {
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
    }

    // NSWindowDelegate: forget closed windows so reopening creates a fresh one
    // (and the closed task window's log reader stops polling).
    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, let id = window.identifier?.rawValue else { return }
        if id.hasPrefix("task:") {
            taskWindows[String(id.dropFirst("task:".count))] = nil
        } else {
            singletons[id] = nil
        }
    }
}
