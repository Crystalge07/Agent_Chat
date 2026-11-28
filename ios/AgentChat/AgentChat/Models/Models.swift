//
//  Models.swift
//  AgentChat
//
//  The data the server sends, as Swift types. Field names match the server's
//  JSON exactly (camelCase), so `Codable` can decode them with no custom code.
//
//  `Codable` = Swift's built-in JSON encoding/decoding. Declaring a struct
//  Codable makes the compiler generate the decode logic from the properties.
//  Optional properties (`String?`) decode to nil when the key is missing or null.
//
//  `Sendable` tells Swift's concurrency checker these values are safe to pass
//  between threads (they're immutable value types).
//

import Foundation

// `nonisolated`: this project makes every type @MainActor by default
// (SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor). Plain data/networking types
// don't touch the UI, and Siri (App Intents) / ActivityKit use them off the
// main thread, so they opt out of that default.

// MARK: - Agents

/// The three coding agents. `String` raw values match the server ("claude").
nonisolated enum Agent: String, Codable, CaseIterable, Identifiable, Sendable {
    case claude, cursor, codex

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .claude: "Claude"
        case .cursor: "Cursor"
        case .codex: "Codex"
        }
    }

    /// Initials for the avatar when there's no logo image (DESIGN.md: C, Cu, Cx).
    var initials: String {
        switch self {
        case .claude: "C"
        case .cursor: "Cu"
        case .codex: "Cx"
        }
    }

    /// Name of the optional logo image in Assets.xcassets.
    var logoAsset: String { "agent-\(rawValue)" }
}

// MARK: - Repos (one conversation each)

nonisolated struct Repo: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let displayName: String
    let defaultBranch: String
    let defaultAgent: String
    let status: String // idle | running | waiting_on_user | conflicted | in_review | error
    let lastMessage: LastMessage?
    let statusTask: StatusTask?

    struct LastMessage: Codable, Hashable, Sendable {
        let author: String
        let text: String
        let createdAt: Double // unix milliseconds
    }

    /// The task behind the status dot ("Running · 6m").
    struct StatusTask: Codable, Hashable, Sendable {
        let id: String
        let title: String
        let status: String
        let activeAgent: String?
        let startedAt: Double?
    }

    /// "Hope Drone" → "HD".
    var initials: String {
        let words = displayName.split(whereSeparator: { $0 == " " || $0 == "-" || $0 == "_" })
        return String(words.prefix(2).compactMap(\.first)).uppercased()
    }
}

// MARK: - Tasks

/// Named AgentTask (not Task) because `Task` is Swift's built-in concurrency type.
nonisolated struct AgentTask: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let repoId: String
    let title: String
    let status: TaskStatus
    let branch: String?
    let activeAgent: String?
    let queuePosition: Int?
    let changedFiles: [String]
    let conflictFiles: [String]
    let prNumber: Int?
    let prUrl: String?
    let summary: String?
    let testsStatus: String?
    let stats: DiffStats?
    let error: String?
    let startedAt: Double?
    let createdAt: Double
    let updatedAt: Double

    var agent: Agent? { activeAgent.flatMap(Agent.init(rawValue:)) }

    /// True while an agent is (or will soon be) working on it.
    var isActive: Bool { status == .running || status == .queued || status == .waitingOnUser }
}

/// The task lifecycle from the server (PRD 4.10). `unknown` keeps the app
/// working if the server adds a status later.
nonisolated enum TaskStatus: String, Codable, Sendable {
    case queued, running, conflicted, merged, rejected, error, done, stopped, unknown
    case waitingOnUser = "waiting_on_user"
    case inReview = "in_review"

    // A custom decoder so an unexpected value becomes `.unknown` instead of
    // failing the whole response.
    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskStatus(rawValue: raw) ?? .unknown
    }
}

nonisolated struct DiffStats: Codable, Hashable, Sendable {
    let filesChanged: Int
    let additions: Int
    let deletions: Int
}

// MARK: - Messages (chat bubbles)

nonisolated struct ChatMessage: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let repoId: String
    let taskId: String?
    let author: String // "me" | "claude" | "cursor" | "codex" | "system"
    let kind: Kind
    let text: String
    let meta: Meta?
    let createdAt: Double

    enum Kind: String, Codable, Sendable {
        case text, progress, question, result, error, system, unknown
        case prLink = "pr_link"

        init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .unknown
        }
    }

    /// Extra rendering info. Every field is optional: each message kind uses a few.
    struct Meta: Codable, Hashable, Sendable {
        // question
        let options: [String]?
        // result
        let title: String?
        let testsStatus: String?
        let filesChanged: Int?
        let additions: Int?
        let deletions: Int?
        let prNumber: Int?
        let prUrl: String?
        let noChanges: Bool?
        // conflict notice
        let conflict: Bool?
        let files: [String]?
    }

    var isMine: Bool { author == "me" }
    var agent: Agent? { Agent(rawValue: author) }
    var date: Date { Date(timeIntervalSince1970: createdAt / 1000) }
}

// MARK: - API responses

nonisolated struct RepoMessagesPage: Codable, Sendable {
    let messages: [ChatMessage]
    let tasks: [AgentTask]
}

nonisolated struct TaskDetail: Codable, Sendable {
    let task: AgentTask
    let messages: [ChatMessage]
}

nonisolated struct SendResult: Codable, Sendable {
    let message: ChatMessage
    let task: AgentTask
}

nonisolated struct TaskEnvelope: Codable, Sendable {
    let task: AgentTask
}

// MARK: - Adding repos (New Conversation sheet)

/// One row of "Your GitHub repos" (GET /github/repos).
nonisolated struct GitHubRepo: Codable, Identifiable, Hashable, Sendable {
    let fullName: String // "me/hope-drone"
    let name: String
    let owner: String
    let description: String?
    let `private`: Bool // backticks: `private` is a Swift keyword
    let defaultBranch: String
    let repoId: String? // set if it's already a conversation

    var id: String { fullName }
}

/// One row of "On this Mac" (GET /local-repos).
nonisolated struct LocalRepo: Codable, Identifiable, Hashable, Sendable {
    let path: String
    let name: String
    let remote: String
    let repoId: String?

    var id: String { path }
}

/// POST /repos response.
nonisolated struct AddRepoResult: Codable, Sendable {
    let repoId: String
    let cloned: Bool
    let existing: Bool
    let repo: Repo?
}

// MARK: - Diff (GET /tasks/:id/diff)

nonisolated struct StructuredDiff: Codable, Sendable {
    let base: String
    let files: [DiffFile]
    let stats: DiffStats
}

nonisolated struct DiffFile: Codable, Identifiable, Hashable, Sendable {
    let path: String
    let oldPath: String?
    let status: String // added | deleted | modified | renamed
    let binary: Bool
    let additions: Int
    let deletions: Int
    let hunks: [DiffHunk]

    var id: String { path }
    var fileName: String { (path as NSString).lastPathComponent }
}

nonisolated struct DiffHunk: Codable, Hashable, Sendable {
    let header: String
    let lines: [DiffLine]
}

nonisolated struct DiffLine: Codable, Hashable, Sendable {
    let type: LineType
    let oldLine: Int?
    let newLine: Int?
    let text: String

    enum LineType: String, Codable, Sendable {
        case context, add, del
    }
}

// MARK: - Live events (WebSocket)

/// One event from /ws: `{ "type": "...", "data": {...} }`.
nonisolated enum ServerEvent: Sendable {
    case messageCreated(ChatMessage)
    case taskUpdated(AgentTask)
    case taskProgress(TaskProgress)
    case cloneProgress(CloneProgress)
    case reposChanged
    case other

    struct TaskProgress: Codable, Sendable {
        let taskId: String
        let repoId: String
        let agent: String
        let text: String
        let at: Double
    }

    struct CloneProgress: Codable, Sendable {
        let cloneId: String
        let phase: String // "Receiving objects"
        let percent: Int
    }

    /// Decodes in two steps: first just `type`, then `data` as the matching type.
    static func decode(_ data: Data) -> ServerEvent? {
        struct Head: Decodable { let type: String }
        struct Body<T: Decodable>: Decodable { let data: T }
        let decoder = JSONDecoder()
        guard let head = try? decoder.decode(Head.self, from: data) else { return nil }
        switch head.type {
        case "message.created":
            return (try? decoder.decode(Body<ChatMessage>.self, from: data)).map { .messageCreated($0.data) }
        case "task.updated":
            return (try? decoder.decode(Body<AgentTask>.self, from: data)).map { .taskUpdated($0.data) }
        case "task.progress":
            return (try? decoder.decode(Body<TaskProgress>.self, from: data)).map { .taskProgress($0.data) }
        case "repo.clone.progress":
            return (try? decoder.decode(Body<CloneProgress>.self, from: data)).map { .cloneProgress($0.data) }
        case "repos.changed":
            return .reposChanged
        default:
            return .other
        }
    }
}
