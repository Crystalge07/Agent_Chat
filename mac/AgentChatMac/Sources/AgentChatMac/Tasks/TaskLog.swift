//
//  TaskLog.swift
//  AgentChatMac
//
//  Reads a task's event log, logs/<taskId>.log, as it grows. The server
//  appends one JSON object per line (see server/src/taskLog.ts):
//
//    {"at":…,"type":"prompt","author":"me","text":"@Claude fix …"}
//    {"at":…,"type":"progress","agent":"claude","text":"$ pytest -q"}
//    {"at":…,"type":"result","agent":"claude","text":"…","stats":"3 files +42 −7","prUrl":"…"}
//
//  This is the Swift version of `npm run watch -- <taskId>`: same file,
//  shown in a native window instead of a Terminal. Reading the file (not the
//  WebSocket) means a finished task replays from the start, and the window
//  works even while the server restarts.
//

import Foundation
import Observation

/// One line of the log. Fields are optional because each type uses a few.
struct LogEntry: Decodable, Identifiable, Sendable {
    let at: Double
    let type: String // prompt | progress | question | answer | result | status | system | error
    let author: String?
    let agent: String?
    let text: String?
    let detail: String? // e.g. a short -/+ preview of an edit
    let status: String?
    let stats: String?
    let prUrl: String?

    // Assigned by the reader (line number), so SwiftUI can tell rows apart.
    var id: Int = 0

    enum CodingKeys: String, CodingKey {
        case at, type, author, agent, text, detail, status, stats, prUrl
    }

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

@MainActor
@Observable
final class TaskLogReader {
    let taskId: String
    let fileURL: URL
    private(set) var entries: [LogEntry] = []
    private(set) var fileExists = false

    @ObservationIgnored private var offset: UInt64 = 0
    @ObservationIgnored private var partialLine = Data()
    @ObservationIgnored private var poller: Task<Void, Never>?

    init(taskId: String, logsDir: URL) {
        self.taskId = taskId
        self.fileURL = logsDir.appendingPathComponent("\(taskId).log")
    }

    /// Reads what's there, then checks for new lines ~3 times a second
    /// (like `tail -f`). Polling a small file is cheap and works on every
    /// filesystem, unlike file-change notifications.
    func start() {
        guard poller == nil else { return }
        poller = Task { [weak self] in
            while !Task.isCancelled {
                self?.readNewLines()
                try? await Task.sleep(for: .milliseconds(300))
            }
        }
    }

    func stop() {
        poller?.cancel()
        poller = nil
    }

    private func readNewLines() {
        guard let handle = try? FileHandle(forReadingFrom: fileURL) else {
            fileExists = false
            return
        }
        fileExists = true
        defer { try? handle.close() }
        guard (try? handle.seek(toOffset: offset)) != nil, let chunk = try? handle.readToEnd(), !chunk.isEmpty else { return }
        offset += UInt64(chunk.count)

        // The last line may be half-written; keep it until its newline arrives.
        var buffer = partialLine + chunk
        let newline = UInt8(ascii: "\n")
        if let lastNewline = buffer.lastIndex(of: newline) {
            partialLine = buffer[buffer.index(after: lastNewline)...]
            buffer = buffer[..<lastNewline]
        } else {
            partialLine = buffer
            return
        }

        let decoder = JSONDecoder()
        for line in buffer.split(separator: newline) where !line.isEmpty {
            guard var entry = try? decoder.decode(LogEntry.self, from: Data(line)) else { continue }
            entry.id = entries.count
            entries.append(entry)
        }
    }

    /// The task's title/agent from its first entries (for the window header).
    var prompt: String? { entries.first { $0.type == "prompt" }?.text }
    var isFinished: Bool { entries.last.map { ["result", "error"].contains($0.type) || $0.status == "stopped" } ?? false }
}
