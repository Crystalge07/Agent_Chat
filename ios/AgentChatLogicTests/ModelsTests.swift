//
//  ModelsTests.swift
//  AgentChatLogicTests
//
//  "Contract" tests: can the app decode exactly what the server sends? Each
//  JSON sample matches the server's types (server/src/db/store.ts for tasks
//  and messages, server/src/events.ts for /ws events). If someone renames a
//  field on either side, the app would silently show nothing. These tests
//  catch that instead.
//
//  Swift Testing in one paragraph: `@Test` marks a test function, `#expect`
//  checks a condition (and keeps going if it fails, printing both sides),
//  `#require` checks and stops the test if it fails (it also unwraps
//  optionals). `@Suite` groups tests under one name in the report.
//

import Foundation
import Testing

// `@testable` lets tests see `internal` types (Swift's default access level),
// so the app's code doesn't need to be made `public` just to be tested.
@testable import AgentChatLogic

@Suite("Repo")
struct RepoTests {
    @Test("decodes GET /repos: one busy repo and one idle repo")
    func decodesRepos() throws {
        let repos = try decode([Repo].self, Fixtures.reposJSON)
        #expect(repos.count == 2)

        let busy = repos[0]
        #expect(busy.displayName == "Hope Drone")
        #expect(busy.status == "running")
        #expect(busy.lastMessage?.text == "@Claude raise the takeoff altitude")
        #expect(busy.statusTask?.activeAgent == "claude")

        let idle = repos[1]
        #expect(idle.lastMessage == nil)
        #expect(idle.statusTask == nil)
    }

    @Test("makes up to two initials from the name", arguments: [
        ("Hope Drone", "HD"),
        ("sandbox", "S"),
        ("my-cool_repo name", "MC"),
        ("", ""),
    ])
    func initials(name: String, expected: String) {
        #expect(Repo.fixture(displayName: name).initials == expected)
    }
}

@Suite("AgentTask")
struct AgentTaskTests {
    @Test("decodes a finished task with PR, stats and files")
    func decodesTask() throws {
        let task = try decode(AgentTask.self, Fixtures.taskJSON(status: "in_review"))
        #expect(task.status == .inReview)
        #expect(task.agent == .claude)
        #expect(task.changedFiles == ["flight.py"])
        #expect(task.stats == DiffStats(filesChanged: 1, additions: 3, deletions: 1))
        #expect(task.prNumber == 12)
        #expect(!task.isActive)
    }

    // Every status the server can send (TaskStatus in store.ts) must map to a
    // real case, not fall through to .unknown.
    @Test("maps every server status", arguments: [
        ("queued", TaskStatus.queued), ("running", .running), ("waiting_on_user", .waitingOnUser),
        ("in_review", .inReview), ("conflicted", .conflicted), ("merged", .merged),
        ("rejected", .rejected), ("error", .error), ("done", .done), ("stopped", .stopped),
    ])
    func mapsStatus(raw: String, expected: TaskStatus) throws {
        #expect(try decode(AgentTask.self, Fixtures.taskJSON(status: raw)).status == expected)
    }

    @Test("a status added to the server later becomes .unknown instead of failing")
    func unknownStatus() throws {
        #expect(try decode(AgentTask.self, Fixtures.taskJSON(status: "archived")).status == .unknown)
    }

    @Test("is active only while queued, running or waiting on me", arguments: [
        (TaskStatus.queued, true), (.running, true), (.waitingOnUser, true),
        (.inReview, false), (.conflicted, false), (.merged, false), (.error, false), (.stopped, false),
    ])
    func isActive(status: TaskStatus, expected: Bool) throws {
        let task = try decode(AgentTask.self, Fixtures.taskJSON(status: status.rawValue))
        #expect(task.isActive == expected)
    }

    @Test("an unknown agent name gives no Agent (but still decodes)")
    func unknownAgent() throws {
        let task = try decode(AgentTask.self, Fixtures.taskJSON(status: "running", activeAgent: "\"gemini\""))
        #expect(task.activeAgent == "gemini")
        #expect(task.agent == nil)
    }
}

@Suite("ChatMessage")
struct ChatMessageTests {
    @Test("decodes a question with options")
    func question() throws {
        let json = Fixtures.messageJSON(author: "claude", kind: "question", meta: #"{"options":["Yes","No"]}"#)
        let message = try decode(ChatMessage.self, json)
        #expect(message.kind == .question)
        #expect(message.meta?.options == ["Yes", "No"])
        #expect(message.agent == .claude)
        #expect(!message.isMine)
    }

    @Test("decodes a result with stats and PR link")
    func result() throws {
        let meta = #"{"title":"Raise altitude","testsStatus":"passed","filesChanged":1,"additions":3,"deletions":1,"prNumber":12,"prUrl":"https://github.com/me/hope-drone/pull/12"}"#
        let message = try decode(ChatMessage.self, Fixtures.messageJSON(author: "claude", kind: "result", meta: meta))
        let decodedMeta = try #require(message.meta)
        #expect(decodedMeta.title == "Raise altitude")
        #expect(decodedMeta.testsStatus == "passed")
        #expect(decodedMeta.prNumber == 12)
        #expect(decodedMeta.noChanges == nil)
    }

    @Test("my messages are mine; system messages have no agent")
    func authors() throws {
        let mine = try decode(ChatMessage.self, Fixtures.messageJSON(author: "me", kind: "text"))
        #expect(mine.isMine)
        #expect(mine.agent == nil)
        let system = try decode(ChatMessage.self, Fixtures.messageJSON(author: "system", kind: "system"))
        #expect(!system.isMine)
        #expect(system.agent == nil)
    }

    @Test("maps every server kind, and unknown kinds become .unknown", arguments: [
        ("text", ChatMessage.Kind.text), ("progress", .progress), ("question", .question),
        ("result", .result), ("pr_link", .prLink), ("error", .error), ("system", .system),
        ("voice_note", .unknown),
    ])
    func kinds(raw: String, expected: ChatMessage.Kind) throws {
        #expect(try decode(ChatMessage.self, Fixtures.messageJSON(author: "me", kind: raw)).kind == expected)
    }

    @Test("converts the server's millisecond timestamps to a Date")
    func date() throws {
        let message = try decode(ChatMessage.self, Fixtures.messageJSON(author: "me", kind: "text"))
        #expect(message.date == Date(timeIntervalSince1970: 1_764_360_000))
    }
}

@Suite("ServerEvent (iOS)")
struct ServerEventTests {
    @Test("decodes message.created")
    func messageCreated() throws {
        let json = #"{"type":"message.created","data":"# + Fixtures.messageJSON(author: "me", kind: "text") + "}"
        guard case .messageCreated(let message) = ServerEvent.decode(Data(json.utf8)) else {
            Issue.record("expected .messageCreated") // fails the test with this message
            return
        }
        #expect(message.text == "@Claude raise the takeoff altitude")
    }

    @Test("decodes task.updated")
    func taskUpdated() {
        let json = #"{"type":"task.updated","data":"# + Fixtures.taskJSON(status: "running") + "}"
        guard case .taskUpdated(let task) = ServerEvent.decode(Data(json.utf8)) else {
            Issue.record("expected .taskUpdated")
            return
        }
        #expect(task.status == .running)
    }

    @Test("decodes task.progress")
    func taskProgress() {
        let json = #"{"type":"task.progress","data":{"taskId":"t_8f3k2a","repoId":"hope-drone","agent":"claude","text":"$ pytest -q","at":1764360000000}}"#
        guard case .taskProgress(let progress) = ServerEvent.decode(Data(json.utf8)) else {
            Issue.record("expected .taskProgress")
            return
        }
        #expect(progress.text == "$ pytest -q")
    }

    @Test("decodes repo.clone.progress and repos.changed")
    func cloneAndRepos() {
        let clone = #"{"type":"repo.clone.progress","data":{"cloneId":"c1","phase":"Receiving objects","percent":42}}"#
        guard case .cloneProgress(let progress) = ServerEvent.decode(Data(clone.utf8)) else {
            Issue.record("expected .cloneProgress")
            return
        }
        #expect(progress.percent == 42)

        let changed = #"{"type":"repos.changed","data":{"at":1764360000000}}"#
        guard case .reposChanged = ServerEvent.decode(Data(changed.utf8)) else {
            Issue.record("expected .reposChanged")
            return
        }
    }

    @Test("an event type the app doesn't know yet is .other")
    func unknownType() {
        guard case .other = ServerEvent.decode(Data(#"{"type":"something.new","data":{}}"#.utf8)) else {
            Issue.record("expected .other")
            return
        }
    }

    // nil (dropped) rather than a crash or a half-filled bubble.
    @Test("garbage or a known type with a broken body is dropped", arguments: [
        "not json",
        #"{"data":{}}"#,
        #"{"type":"message.created","data":{"id":"m_1"}}"#,
    ])
    func dropsGarbage(json: String) {
        #expect(ServerEvent.decode(Data(json.utf8)) == nil)
    }
}

@Suite("Diff and repo pickers")
struct DiffAndPickerTests {
    @Test("decodes GET /tasks/:id/diff")
    func diff() throws {
        let json = """
        {"base":"abc123","stats":{"filesChanged":1,"additions":1,"deletions":1},"files":[
          {"path":"src/flight.py","oldPath":null,"status":"modified","binary":false,"additions":1,"deletions":1,
           "hunks":[{"header":"@@ -1,3 +1,3 @@","lines":[
             {"type":"del","oldLine":1,"newLine":null,"text":"ALTITUDE = 10"},
             {"type":"add","oldLine":null,"newLine":1,"text":"ALTITUDE = 20"},
             {"type":"context","oldLine":2,"newLine":2,"text":""}]}]}]}
        """
        let diff = try decode(StructuredDiff.self, json)
        let file = try #require(diff.files.first)
        #expect(file.fileName == "flight.py")
        #expect(file.hunks[0].lines.map(\.type) == [.del, .add, .context])
        #expect(file.hunks[0].lines[1].newLine == 1)
        #expect(diff.stats.additions == 1)
    }

    @Test("decodes GET /github/repos, including the `private` keyword field")
    func githubRepos() throws {
        let json = """
        [{"fullName":"me/hope-drone","name":"hope-drone","owner":"me","description":null,
          "private":true,"defaultBranch":"main","repoId":"hope-drone"}]
        """
        let repo = try #require(try decode([GitHubRepo].self, json).first)
        #expect(repo.private)
        #expect(repo.id == "me/hope-drone")
        #expect(repo.repoId == "hope-drone")
    }

    @Test("decodes POST /repos for a fresh clone")
    func addRepo() throws {
        let json = #"{"repoId":"sandbox","cloned":true,"existing":false,"repo":null}"#
        let result = try decode(AddRepoResult.self, json)
        #expect(result.cloned)
        #expect(result.repo == nil)
    }
}

// MARK: - Helpers

/// Decodes a JSON string the way the app does (a plain JSONDecoder).
func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

extension Repo {
    static func fixture(displayName: String) -> Repo {
        Repo(id: "r", displayName: displayName, defaultBranch: "main", defaultAgent: "claude", status: "idle", lastMessage: nil, statusTask: nil)
    }
}

/// JSON shaped exactly like the server's responses.
enum Fixtures {
    static let reposJSON = """
    [
      {"id":"hope-drone","displayName":"Hope Drone","defaultBranch":"main","defaultAgent":"claude",
       "status":"running",
       "lastMessage":{"author":"me","text":"@Claude raise the takeoff altitude","createdAt":1764360000000},
       "statusTask":{"id":"t_8f3k2a","title":"Raise takeoff altitude","status":"running","activeAgent":"claude","startedAt":1764360000000}},
      {"id":"sandbox","displayName":"Sandbox","defaultBranch":"main","defaultAgent":"codex",
       "status":"idle","lastMessage":null,"statusTask":null}
    ]
    """

    /// A full Task, as in server/src/db/store.ts. It includes server-only
    /// fields (baseSha, worktreePath) the app ignores, to prove extra fields
    /// don't break decoding. `activeAgent` is raw JSON so tests can pass null.
    static func taskJSON(status: String, activeAgent: String = "\"claude\"") -> String {
        """
        {"id":"t_8f3k2a","repoId":"hope-drone","title":"Raise takeoff altitude","status":"\(status)",
         "branch":"agent/t_8f3k2a","baseSha":"abc123","worktreePath":"/tmp/wt","activeAgent":\(activeAgent),
         "queuePosition":null,"changedFiles":["flight.py"],"conflictFiles":[],"prNumber":12,
         "prUrl":"https://github.com/me/hope-drone/pull/12","summary":"Raised ALTITUDE to 20.",
         "testsStatus":"passed","stats":{"filesChanged":1,"additions":3,"deletions":1},"error":null,
         "startedAt":1764360000000,"createdAt":1764360000000,"updatedAt":1764360060000}
        """
    }

    /// A Message, as in server/src/db/store.ts. `meta` is raw JSON ("null" by default).
    static func messageJSON(author: String, kind: String, meta: String = "null") -> String {
        """
        {"id":"m_0123456789ab","repoId":"hope-drone","taskId":"t_8f3k2a","author":"\(author)",
         "kind":"\(kind)","text":"@Claude raise the takeoff altitude","meta":\(meta),"createdAt":1764360000000}
        """
    }
}
