// swift-tools-version: 6.0
//
// AgentChat for Mac: a menu-bar companion for the AgentChat server.
//
// It's a Swift package (not an Xcode project) so it builds from the command
// line with `swift build` and can also be opened directly in Xcode
// (File → Open → this Package.swift). No third-party dependencies.

import PackageDescription

let package = Package(
    name: "AgentChatMac",
    platforms: [.macOS(.v14)], // MenuBarExtra, @Observable
    targets: [
        .executableTarget(
            name: "AgentChatMac",
            path: "Sources/AgentChatMac"
        ),
        // Unit tests: `swift test` from mac/AgentChatMac (or Cmd-U in Xcode).
        // They use Swift Testing (`import Testing`), which ships with Xcode,
        // so this is still dependency-free. `@testable import AgentChatMac`
        // works on an executable target, so the app code stays where it is.
        .testTarget(
            name: "AgentChatMacTests",
            dependencies: ["AgentChatMac"],
            path: "Tests/AgentChatMacTests"
        ),
    ]
)
