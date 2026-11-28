//
//  AgentChatMacApp.swift
//  AgentChatMac
//
//  The app's entry point: a menu-bar icon (no Dock icon) that runs the
//  AgentChat server, shows what the agents are doing, and pairs the iPhone.
//
//  Run it:   cd mac/AgentChatMac && swift run
//  Or open mac/AgentChatMac/Package.swift in Xcode and press Run.
//

import AppKit
import SwiftUI

@main
struct AgentChatMacApp: App {
    // An NSApplicationDelegate for the few things SwiftUI's App doesn't cover:
    // hiding the Dock icon, and stopping our server when the app quits.
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        // MenuBarExtra = an icon in the menu bar with a menu (macOS 13+).
        MenuBarExtra {
            MenuContent(controller: appDelegate.controller, windows: appDelegate.windows)
        } label: {
            // The icon fills in while the server is running.
            // Plus how many agents are working, e.g. "💬 2", so you can see
            // at a glance without opening anything.
            let working = appDelegate.controller.activeTasks.count
            HStack(spacing: 3) {
                Image(systemName: appDelegate.controller.isRunning ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right")
                if working > 0 { Text("\(working)") }
            }
            .accessibilityLabel(working > 0 ? "AgentChat, \(working) agents working" : "AgentChat")
        }
        .menuBarExtraStyle(.menu)
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let controller = ServerController()
    let windows = WindowManager()

    func applicationDidFinishLaunching(_ notification: Notification) {
        // .accessory = no Dock icon and no app menu: a menu-bar-only app.
        // (A built .app would set LSUIElement in Info.plist instead; a Swift
        // package has no Info.plist, so we do it in code.)
        NSApp.setActivationPolicy(.accessory)

        // Show the main window on launch, so opening the app always shows
        // something even if the menu-bar icon is hidden (e.g. by the notch).
        windows.openMain(controller: controller)

        // When an agent starts a run, pop its live window (the native version
        // of the server's DEMO_TERMINALS Terminal windows). Can be turned off
        // in the menu.
        controller.onTaskStarted = { [weak self] task in
            guard let self, UserDefaults.standard.object(forKey: AppSettings.autoOpenTaskWindows) as? Bool ?? true,
                  let config = self.controller.config else { return }
            self.windows.openTask(task, repoName: self.controller.repoNames[task.repoId], logsDir: config.logsDir)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        controller.shutdown()
    }

    // Opening the app again (Spotlight, double-click) while it's already
    // running lands here instead of starting a second copy: bring the
    // window back.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        windows.openMain(controller: controller)
        return true
    }

    // Closing the last window must not quit a menu-bar app.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}
