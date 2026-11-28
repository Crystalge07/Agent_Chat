//
//  AgentIntents.swift
//  AgentChat
//
//  Siri + Shortcuts via App Intents (PRD section 5):
//    "Tell Claude to fix the takeoff bug in Hope Drone" → StartTaskIntent
//    "What's the status of my agents?"                  → AgentStatusIntent
//
//  App Intents run outside the UI (often without opening the app), so they
//  use APIClient.fromSettings() directly instead of the AppModel.
//

import AppIntents

// `nonisolated`: this project makes every type @MainActor by default
// (SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor). Plain data/networking types
// don't touch the UI, and Siri (App Intents) / ActivityKit use them off the
// main thread, so they opt out of that default.

// MARK: - Parameters Siri can understand

/// The agent, as a fixed list Siri can match by name.
nonisolated enum AgentChoice: String, AppEnum {
    case claude, cursor, codex

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Agent"
    static let caseDisplayRepresentations: [AgentChoice: DisplayRepresentation] = [
        .claude: "Claude",
        .cursor: "Cursor",
        .codex: "Codex",
    ]
}

/// A repo, loaded live from the server so Siri knows "Hope Drone".
nonisolated struct RepoEntity: AppEntity {
    let id: String
    let name: String

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Repo"
    static let defaultQuery = RepoQuery()
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

nonisolated struct RepoQuery: EntityQuery, EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [RepoEntity] {
        try await allRepos().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [RepoEntity] {
        try await allRepos()
    }

    func entities(matching string: String) async throws -> [RepoEntity] {
        try await allRepos().filter { $0.name.localizedCaseInsensitiveContains(string) }
    }

    private func allRepos() async throws -> [RepoEntity] {
        guard let client = APIClient.fromSettings() else { throw APIError(message: "Open AgentChat and set up the server first.") }
        return try await client.repos().map { RepoEntity(id: $0.id, name: $0.displayName) }
    }
}

// MARK: - Intents

struct StartTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Start a Coding Task"
    static let description = IntentDescription("Ask one of your coding agents to do something in a repo.")

    @Parameter(title: "Agent") var agent: AgentChoice
    @Parameter(title: "Repo") var repo: RepoEntity
    @Parameter(title: "Request", inputOptions: String.IntentInputOptions(multiline: true)) var request: String

    static var parameterSummary: some ParameterSummary {
        Summary("Tell \(\.$agent) to \(\.$request) in \(\.$repo)")
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let client = APIClient.fromSettings() else { throw APIError(message: "Open AgentChat and set up the server first.") }
        let name = AgentChoice.caseDisplayRepresentations[agent]?.title ?? "Agent"
        // Same as typing "@Claude <request>" in the repo's chat.
        let result = try await client.sendToRepo(repo.id, text: "@\(agent.rawValue.capitalized) \(request)")
        return .result(dialog: "\(name) is on it: \(result.task.title).")
    }
}

struct AgentStatusIntent: AppIntent {
    static let title: LocalizedStringResource = "Agent Status"
    static let description = IntentDescription("Hear what your coding agents are doing.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let client = APIClient.fromSettings() else { throw APIError(message: "Open AgentChat and set up the server first.") }
        let busy = try await client.repos().filter { $0.statusTask != nil }
        guard !busy.isEmpty else { return .result(dialog: "All quiet. No agents are working right now.") }
        let lines = busy.map { repo -> String in
            let task = repo.statusTask!
            let agent = task.activeAgent.flatMap(Agent.init(rawValue:))?.displayName ?? "An agent"
            let state = switch task.status {
            case "running", "queued": "is working on"
            case "waiting_on_user": "needs you for"
            case "in_review": "finished"
            case "conflicted": "has conflicts in"
            default: "stopped on"
            }
            return "\(agent) \(state) \(task.title) in \(repo.displayName)."
        }
        return .result(dialog: "\(lines.joined(separator: " "))")
    }
}

// MARK: - Siri phrases (no setup needed: they appear automatically)

struct AgentChatShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: StartTaskIntent(),
            phrases: [
                "Tell \(\.$agent) in \(.applicationName) to do something",
                "Start a \(.applicationName) task",
            ],
            shortTitle: "Start Task",
            systemImageName: "bubble.left.and.text.bubble.right"
        )
        AppShortcut(
            intent: AgentStatusIntent(),
            phrases: [
                "What's the status of my agents in \(.applicationName)",
                "\(.applicationName) status",
            ],
            shortTitle: "Agent Status",
            systemImageName: "list.bullet.circle"
        )
    }
}
