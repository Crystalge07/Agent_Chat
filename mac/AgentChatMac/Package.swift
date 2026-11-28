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
    ]
)
