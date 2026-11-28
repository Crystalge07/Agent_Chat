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
                // Pairing links (the Mac app's QR code) need a yes first.
                // `presenting:` hands the parked request to the buttons, and
                // the alert shows whenever `isPresented` is true.
                .alert(
                    "Connect to this server?",
                    isPresented: Binding(
                        get: { model.pendingPairing != nil },
                        set: { if !$0 { model.pendingPairing = nil } }
                    ),
                    presenting: model.pendingPairing
                ) { request in
                    Button("Connect") { Task { await model.acceptPairing(request) } }
                    Button("Cancel", role: .cancel) { model.pendingPairing = nil }
                } message: { request in
                    Text("AgentChat will use \(request.serverURL) and its token from now on. Only connect if this QR code came from your own Mac.")
                }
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
