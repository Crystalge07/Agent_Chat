//
//  ServerConfigTests.swift
//  AgentChatMacTests
//
//  The menu-bar app reads server/.env to learn the port, the token and the
//  logs folder. If it reads them differently from the server, the app talks
//  to the wrong port or shows a QR code with the wrong token. These tests pin
//  down the .env rules and the defaults (which must match server/src/config.ts).
//
//  Swift Testing in one paragraph: `@Test` marks a test function, `#expect`
//  checks a condition (and keeps going if it fails, printing both sides),
//  `#require` checks and stops the test if it fails. `@Suite` just groups
//  tests under one name in the test report.
//

import Foundation
import Testing

// `@testable` lets the tests see `internal` types (the default access level),
// so the app code doesn't have to be made `public` just to be tested.
@testable import AgentChatMac

@Suite("DotEnv")
struct DotEnvTests {
    @Test("reads KEY=VALUE lines, skips comments and junk")
    func readsBasicLines() throws {
        // Keep `dir` in a variable: the folder is deleted as soon as TempDir is freed.
        let dir = try TempDir()
        let file = try dir.write(".env", """
        # a comment
        PORT=4000
          HOST = 0.0.0.0
        not a setting
        EMPTY=
        """)
        let env = DotEnv.read(file)
        #expect(env["PORT"] == "4000")
        // Spaces around the key and value are trimmed, like Node's --env-file.
        #expect(env["HOST"] == "0.0.0.0")
        #expect(env["EMPTY"] == "")
        #expect(env["# a comment"] == nil)
        #expect(env.count == 3)
    }

    @Test("strips one pair of matching quotes, but not mismatched ones")
    func stripsQuotes() throws {
        // Keep `dir` in a variable: the folder is deleted as soon as TempDir is freed.
        let dir = try TempDir()
        let file = try dir.write(".env", """
        DOUBLE="hello world"
        SINGLE='hi'
        MISMATCHED="oops'
        INNER=a"b"c
        """)
        let env = DotEnv.read(file)
        #expect(env["DOUBLE"] == "hello world")
        #expect(env["SINGLE"] == "hi")
        #expect(env["MISMATCHED"] == "\"oops'")
        #expect(env["INNER"] == "a\"b\"c")
    }

    @Test("keeps everything after the first = (tokens can contain =)")
    func keepsEqualsInValue() throws {
        // Keep `dir` in a variable: the folder is deleted as soon as TempDir is freed.
        let dir = try TempDir()
        let file = try dir.write(".env", "AUTH_TOKEN=abc==def=\n")
        #expect(DotEnv.read(file)["AUTH_TOKEN"] == "abc==def=")
    }

    @Test("a missing file is just empty, not an error")
    func missingFile() {
        #expect(DotEnv.read(URL(fileURLWithPath: "/nonexistent/.env")).isEmpty)
    }
}

@Suite("ServerConfig")
struct ServerConfigTests {
    @Test("fills the server's defaults when .env is empty")
    func defaults() throws {
        let project = try TempDir.agentChatProject(env: "")
        let config = try ServerConfig.load(projectDir: project.url)
        #expect(config.port == 3000)
        #expect(config.listenHost == "::")
        #expect(config.authToken == nil)
        // LOGS_DIR defaults to ../logs relative to server/, i.e. <project>/logs.
        #expect(config.logsDir.path == project.url.appendingPathComponent("logs").standardizedFileURL.path)
    }

    @Test("reads PORT, HOST, AUTH_TOKEN and a relative LOGS_DIR")
    func readsValues() throws {
        let project = try TempDir.agentChatProject(env: """
        PORT=4123
        HOST=100.64.1.2
        AUTH_TOKEN=secret-token
        LOGS_DIR=./my-logs
        """)
        let config = try ServerConfig.load(projectDir: project.url)
        #expect(config.port == 4123)
        #expect(config.listenHost == "100.64.1.2")
        #expect(config.authToken == "secret-token")
        #expect(config.logsDir.path == project.url.appendingPathComponent("server/my-logs").standardizedFileURL.path)
    }

    // `arguments:` runs the same test once per value, and the report shows
    // each one separately (like a table-driven test).
    @Test("treats an empty or placeholder token as missing", arguments: ["AUTH_TOKEN=", "AUTH_TOKEN=replace-me"])
    func placeholderToken(line: String) throws {
        let project = try TempDir.agentChatProject(env: line)
        #expect(try ServerConfig.load(projectDir: project.url).authToken == nil)
    }

    @Test("a garbage PORT falls back to 3000")
    func badPort() throws {
        let project = try TempDir.agentChatProject(env: "PORT=abc")
        #expect(try ServerConfig.load(projectDir: project.url).port == 3000)
    }

    @Test("refuses a folder that isn't the AgentChat project")
    func notAProject() throws {
        let dir = try TempDir()
        #expect(throws: ConfigError.self) {
            try ServerConfig.load(projectDir: dir.url)
        }
    }

    // The Mac connects to its own server. "All interfaces" hosts mean
    // localhost works; a specific host has to be used exactly, and IPv6
    // literals need [brackets] inside a URL.
    @Test("builds the local URL from HOST", arguments: [
        ("::", "http://localhost:3000"),
        ("0.0.0.0", "http://localhost:3000"),
        ("", "http://localhost:3000"),
        ("100.64.1.2", "http://100.64.1.2:3000"),
        ("fd7a:115c::1", "http://[fd7a:115c::1]:3000"),
    ])
    func localBaseURL(host: String, expected: String) {
        let config = ServerConfig.fixture(listenHost: host)
        #expect(config.localBaseURL.absoluteString == expected)
    }
}

@Suite("ProjectLocator")
struct ProjectLocatorTests {
    @Test("recognizes the project by server/package.json + mac/build-app.sh")
    func isProject() throws {
        let project = try TempDir.agentChatProject(env: "")
        #expect(ProjectLocator.isProject(project.url))
        // Only one of the two marker files isn't enough.
        try FileManager.default.removeItem(at: project.url.appendingPathComponent("mac/build-app.sh"))
        #expect(!ProjectLocator.isProject(project.url))
    }
}

// MARK: - Helpers

extension ServerConfig {
    /// A config with sensible values, for tests that only care about one field.
    static func fixture(port: Int = 3000, listenHost: String = "::") -> ServerConfig {
        let root = URL(fileURLWithPath: "/tmp/agentchat")
        return ServerConfig(
            projectDir: root,
            serverDir: root.appendingPathComponent("server"),
            port: port,
            listenHost: listenHost,
            authToken: "t",
            logsDir: root.appendingPathComponent("logs")
        )
    }
}
