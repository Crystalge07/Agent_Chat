//
//  TempDir.swift
//  AgentChatMacTests
//
//  A fresh, empty folder per test, so tests never share files or touch the
//  real project. It's deleted when the TempDir value goes away.
//
//  Why a `final class` and not a struct: `deinit` (code that runs when the
//  value is freed) only exists on classes. That's what cleans up the folder.
//

import Foundation

final class TempDir {
    let url: URL

    init() throws {
        url = FileManager.default.temporaryDirectory
            .appendingPathComponent("agentchat-mac-tests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }

    deinit {
        try? FileManager.default.removeItem(at: url)
    }

    /// Writes `contents` to a file inside the folder (creating subfolders) and returns its URL.
    @discardableResult
    func write(_ relativePath: String, _ contents: String) throws -> URL {
        let file = url.appendingPathComponent(relativePath)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try contents.write(to: file, atomically: true, encoding: .utf8)
        return file
    }

    /// Appends to a file without rewriting it, the way the server grows a task log.
    func append(_ relativePath: String, _ contents: String) throws {
        let handle = try FileHandle(forWritingTo: url.appendingPathComponent(relativePath))
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: Data(contents.utf8))
    }

    /// A folder that looks like the AgentChat project to the Mac app:
    /// mac/build-app.sh, server/package.json, and server/.env with the given contents.
    static func agentChatProject(env: String) throws -> TempDir {
        let dir = try TempDir()
        try dir.write("mac/build-app.sh", "#!/bin/zsh\n")
        try dir.write("server/package.json", "{}\n")
        try dir.write("server/.env", env)
        return dir
    }
}
