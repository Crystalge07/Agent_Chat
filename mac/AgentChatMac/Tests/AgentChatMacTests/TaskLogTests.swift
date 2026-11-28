//
//  TaskLogTests.swift
//  AgentChatMacTests
//
//  The task window tails logs/<taskId>.log while the server is still writing
//  it. The tricky part is a line that's only half written when we read: it
//  must wait for its newline instead of being dropped or parsed as junk.
//

import Foundation
import Testing
@testable import AgentChatMac

// `@MainActor` on the suite: TaskLogReader is a main-actor class (it feeds
// SwiftUI), so the tests that use it run on the main actor too.
@MainActor
@Suite("TaskLogReader")
struct TaskLogReaderTests {
    @Test("decodes each JSON line into an entry, numbered in order")
    func readsEntries() async throws {
        let dir = try TempDir()
        try dir.write("t_1.log", """
        {"at":1,"type":"prompt","author":"me","text":"@Claude fix takeoff"}
        {"at":2,"type":"progress","agent":"claude","text":"$ pytest -q"}
        {"at":3,"type":"result","agent":"claude","text":"Done","stats":"1 file +1 −1","prUrl":"https://github.com/me/x/pull/1"}

        """)
        let reader = TaskLogReader(taskId: "t_1", logsDir: dir.url)
        reader.start()
        defer { reader.stop() }

        try await waitUntil { reader.entries.count == 3 }
        #expect(reader.fileExists)
        #expect(reader.entries.map(\.id) == [0, 1, 2])
        #expect(reader.entries.map(\.type) == ["prompt", "progress", "result"])
        #expect(reader.prompt == "@Claude fix takeoff")
        #expect(reader.entries[2].prUrl == "https://github.com/me/x/pull/1")
        #expect(reader.isFinished)
    }

    @Test("holds a half-written line until its newline arrives")
    func partialLine() async throws {
        let dir = try TempDir()
        // The second line is cut off mid-JSON, like a write caught halfway.
        try dir.write("t_2.log", #"{"at":1,"type":"prompt","author":"me","text":"go"}"# + "\n" + #"{"at":2,"type":"prog"#)
        let reader = TaskLogReader(taskId: "t_2", logsDir: dir.url)
        reader.start()
        defer { reader.stop() }

        try await waitUntil { reader.entries.count == 1 }
        #expect(!reader.isFinished)

        // The server finishes the line, then appends a final status.
        try dir.append("t_2.log", #"ress","agent":"claude","text":"$ ls"}"# + "\n")
        try dir.append("t_2.log", #"{"at":3,"type":"status","status":"stopped"}"# + "\n")

        try await waitUntil { reader.entries.count == 3 }
        #expect(reader.entries[1].type == "progress")
        #expect(reader.entries[1].text == "$ ls")
        #expect(reader.isFinished) // a "stopped" status ends the task too
    }

    @Test("skips lines that aren't valid JSON instead of stopping")
    func skipsBadLines() async throws {
        let dir = try TempDir()
        try dir.write("t_3.log", """
        not json at all
        {"at":1,"type":"error","text":"boom"}

        """)
        let reader = TaskLogReader(taskId: "t_3", logsDir: dir.url)
        reader.start()
        defer { reader.stop() }

        try await waitUntil { reader.entries.count == 1 }
        #expect(reader.entries[0].type == "error")
        #expect(reader.entries[0].id == 0) // numbering only counts real entries
        #expect(reader.isFinished)
    }

    @Test("reports a missing file (task log not created yet)")
    func missingFile() async throws {
        let dir = try TempDir()
        let reader = TaskLogReader(taskId: "nope", logsDir: dir.url)
        reader.start()
        defer { reader.stop() }
        try await Task.sleep(for: .milliseconds(400)) // let it poll at least once
        #expect(!reader.fileExists)
        #expect(reader.entries.isEmpty)
    }
}

@Suite("LogEntry")
struct LogEntryTests {
    @Test("converts the server's millisecond timestamps to a Date")
    func date() throws {
        let entry = try JSONDecoder().decode(LogEntry.self, from: Data(#"{"at":1764360000000,"type":"system"}"#.utf8))
        #expect(entry.date == Date(timeIntervalSince1970: 1_764_360_000))
        #expect(entry.text == nil)
    }
}

/// The reader polls every 300 ms in the background, so tests wait for the
/// result instead of checking right away (like `eventually` in server/test).
@MainActor
func waitUntil(timeout: Duration = .seconds(3), _ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now + timeout
    while !condition() {
        if ContinuousClock.now > deadline {
            Issue.record("timed out waiting for condition")
            return
        }
        try await Task.sleep(for: .milliseconds(20))
    }
}
