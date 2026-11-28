//
//  AgentChatApp.swift
//  AgentChat
//
//  The app's entry point. `@main` tells Swift to start here.
//
//  It creates the one AppModel and puts it in the SwiftUI "environment", so
//  any view can read it with `@Environment(AppModel.self)` without passing
//  it through every initializer.
//

import SwiftUI

@main
struct AgentChatApp: App {
    // `@State` keeps the model alive for the app's whole lifetime (SwiftUI
    // would otherwise recreate it whenever this struct is re-evaluated).
    @State private var model = AppModel()
    @AppStorage(SettingsKeys.appearance) private var appearance = "system"
    // scenePhase tells us when the app goes to the background/foreground.
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ConversationsView()
                .environment(model)
                .preferredColorScheme(colorScheme)
                // Deep links: agentchat://task/<id>
                .onOpenURL { model.open($0) }
                .task { await model.connect() }
                .onChange(of: scenePhase) { _, phase in
                    // Free Apple account = no push, so the socket only runs
                    // while the app is open. Reconnect + refresh on return.
                    switch phase {
                    case .active: Task { await model.connect() }
                    case .background: model.disconnect()
                    default: break
                    }
                }
        }
    }

    private var colorScheme: ColorScheme? {
        switch appearance {
        case "light": .light
        case "dark": .dark
        default: nil // follow the system
        }
    }
}
