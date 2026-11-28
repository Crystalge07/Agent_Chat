// swift-tools-version: 6.0
//
// AgentChatLogicTests: unit tests for the iOS app's non-UI code (the server's
// JSON models and the API client), runnable from the terminal:
//
//     cd ios && swift test
//
// Why a separate Swift package instead of an Xcode test target: adding a test
// target means editing the .xcodeproj, which we never do by hand (CLAUDE.md).
// This package doesn't copy anything. It compiles the app's own source files
// straight from ios/AgentChat/AgentChat, so the tests always check the code
// the app ships. Nothing here changes the Xcode project or the app build.
//
// Only Foundation-only files can be listed below. Files that import SwiftUI,
// UIKit, WidgetKit or ActivityKit build for iOS only, and `swift test` runs
// on the Mac.

import PackageDescription

let package = Package(
    name: "AgentChatLogic",
    platforms: [.macOS(.v14), .iOS(.v17)],
    targets: [
        // The app files under test, built as a library named AgentChatLogic.
        .target(
            name: "AgentChatLogic",
            path: "AgentChat/AgentChat",
            // The iOS-only (UI, widget, Siri) code, skipped here. Listing the
            // folders keeps SwiftPM from warning about files it isn't building.
            exclude: [
                "App", "Intents", "Shared", "Views", "Theme.swift",
                "Networking/LiveUpdates.swift", "Assets.xcassets",
            ],
            sources: [
                "Models/Models.swift",
                "Networking/APIClient.swift",
                "Networking/Keychain.swift", // APIClient.fromSettings() reads the token from it
            ]
        ),
        .testTarget(
            name: "AgentChatLogicTests",
            dependencies: ["AgentChatLogic"],
            path: "AgentChatLogicTests"
        ),
    ]
)
