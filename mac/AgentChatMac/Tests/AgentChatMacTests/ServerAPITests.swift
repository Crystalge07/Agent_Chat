//
//  ServerAPITests.swift
//  AgentChatMacTests
//
//  The menu-bar app decodes a small slice of the server's JSON: /repos and
//  the /ws events. The JSON here is copied from what the server really sends
//  (see server/src/events.ts and server/src/db/store.ts), so if the app's
//  models drift from the server's, these fail.
//

import Foundation
import Testing
@testable import AgentChatMac

@Suite("ServerEvent decoding (Mac)")
struct MacServerEventTests {
    @Test("decodes task.updated into a TaskInfo, ignoring fields it doesn't use")
    func taskUpdated() throws {
        let json = """
        {"type":"task.updated","data":{
          "id":"t_8f3k2a","repoId":"hope-drone","title":"Fix takeoff altitude",
          "status":"running","branch":"agent/t_8f3k2a","activeAgent":"claude",
          "queuePosition":null,"changedFiles":[],"conflictFiles":[],"prNumber":null,
          "prUrl":null,"summary":null,"testsStatus":null,"stats":null,"error":null,
          "startedAt":1764360000000,"createdAt":1764360000000,"updatedAt":1764360000000}}
        """
        guard case .taskUpdated(let task) = ServerEvent.decode(Data(json.utf8)) else {
            Issue.record("expected .taskUpdated") // fails the test with this message
            return
        }
        #expect(task.id == "t_8f3k2a")
        #expect(task.repoId == "hope-drone")
        #expect(task.status == "running")
        #expect(task.activeAgent == "claude")
    }

    @Test("decodes repos.changed")
    func reposChanged() {
        let json = #"{"type":"repos.changed","data":{"at":1764360000000}}"#
        guard case .reposChanged = ServerEvent.decode(Data(json.utf8)) else {
            Issue.record("expected .reposChanged")
            return
        }
    }

    @Test("decodes task.progress into the task id + latest step")
    func taskProgress() {
        let json = #"{"type":"task.progress","data":{"taskId":"t_1","repoId":"r","agent":"claude","text":"$ ls","at":1}}"#
        guard case .taskProgress(let taskId, let text) = ServerEvent.decode(Data(json.utf8)) else {
            Issue.record("expected .taskProgress")
            return
        }
        #expect(taskId == "t_1")
        #expect(text == "$ ls")
    }

    // The server says "hello" on every (re)connect; that's the app's cue to
    // reload, because events sent while it was disconnected are gone.
    @Test("decodes the server's hello as .connected")
    func hello() {
        guard case .connected = ServerEvent.decode(Data(#"{"type":"hello","data":{}}"#.utf8)) else {
            Issue.record("expected .connected")
            return
        }
    }

    // `#"..."#` is a raw string: backslashes and quotes inside don't need escaping.
    @Test("events it doesn't care about, and garbage, become .other (never a crash)", arguments: [
        #"{"type":"something.new","data":{}}"#,
        #"{"type":"task.updated","data":{"id":"missing-fields"}}"#,
        #"{"no":"type"}"#,
        "not json",
    ])
    func ignoresOthers(json: String) {
        guard case .other = ServerEvent.decode(Data(json.utf8)) else {
            Issue.record("expected .other for \(json)")
            return
        }
    }
}

@Suite("TaskInfo")
struct TaskInfoTests {
    @Test("is active while queued, running or waiting on me", arguments: [
        ("queued", true), ("running", true), ("waiting_on_user", true),
        ("in_review", false), ("merged", false), ("error", false), ("stopped", false),
    ])
    func isActive(status: String, expected: Bool) {
        #expect(TaskInfo.fixture(status: status).isActive == expected)
    }

    @Test("capitalizes the agent's name, with a fallback")
    func agentName() {
        #expect(TaskInfo.fixture(activeAgent: "claude").agentName == "Claude")
        #expect(TaskInfo.fixture(activeAgent: "codex").agentName == "Codex")
        #expect(TaskInfo.fixture(activeAgent: nil).agentName == "Agent")
        #expect(TaskInfo.fixture(activeAgent: "").agentName == "Agent")
    }
}

@Suite("ServerAPI")
struct ServerAPITests {
    @Test("decodes GET /repos, including a repo with no running task")
    func decodesRepos() throws {
        let json = """
        [
          {"id":"hope-drone","displayName":"Hope Drone","defaultBranch":"main","defaultAgent":"claude",
           "status":"running","lastMessage":{"author":"me","text":"@Claude fix it","createdAt":1},
           "statusTask":{"id":"t_1","title":"Fix it","status":"running","activeAgent":"claude","startedAt":1}},
          {"id":"sandbox","displayName":"Sandbox","defaultBranch":"main","defaultAgent":"claude",
           "status":"idle","lastMessage":null,"statusTask":null}
        ]
        """
        let repos = try JSONDecoder().decode([RepoInfo].self, from: Data(json.utf8))
        #expect(repos.map(\.id) == ["hope-drone", "sandbox"])
        #expect(repos[0].statusTask?.title == "Fix it")
        #expect(repos[1].statusTask == nil)
    }

    @Test("turns http(s) into ws(s) for the event stream", arguments: [
        ("http://localhost:3000", "ws://localhost:3000/ws"),
        ("https://mac.tailnet.ts.net", "wss://mac.tailnet.ts.net/ws"),
    ])
    func webSocketURL(base: String, expected: String) throws {
        let api = ServerAPI(baseURL: try #require(URL(string: base)), token: "t")
        #expect(api.webSocketURL.absoluteString == expected)
    }

    @Test("asking for repos without a token fails before touching the network")
    func reposNeedsToken() async {
        let api = ServerAPI(baseURL: URL(string: "http://localhost:1")!, token: nil)
        await #expect(throws: ConfigError.self) {
            try await api.repos()
        }
    }
}

// MARK: - Helpers

extension TaskInfo {
    static func fixture(status: String = "running", activeAgent: String? = "claude") -> TaskInfo {
        TaskInfo(id: "t_1", repoId: "hope-drone", title: "Fix it", status: status, activeAgent: activeAgent, startedAt: 1_764_360_000_000)
    }
}
