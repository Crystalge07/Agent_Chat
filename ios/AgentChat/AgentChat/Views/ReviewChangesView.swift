//
//  ReviewChangesView.swift
//  AgentChat
//
//  The native diff viewer (PRD 4.6, DESIGN.md 4.4), shown as a sheet.
//  The server sends the diff as structured JSON (files → hunks → lines),
//  so this view only has to lay it out: no diff parsing on the phone.
//

import SwiftUI

struct ReviewChangesView: View {
    let taskId: String
    let actions: TaskActionState
    var onKeepGoing: () -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var diff: StructuredDiff?
    @State private var loadError: String?
    @State private var selectedPath: String?

    private var task: AgentTask? { model.tasks[taskId] }
    private var selectedFile: DiffFile? { diff?.files.first { $0.path == selectedPath } ?? diff?.files.first }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let task { summaryCell(task) }
                    if let diff {
                        if diff.files.isEmpty {
                            ContentUnavailableView("No changes", systemImage: "doc.text", description: Text("This task didn't change any files."))
                        } else {
                            filePicker(diff.files)
                            if let file = selectedFile { DiffCell(file: file) }
                        }
                    } else if let loadError {
                        ContentUnavailableView("Couldn't load the diff", systemImage: "exclamationmark.triangle", description: Text(loadError))
                    } else {
                        ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                    }
                }
                .padding(Theme.screenPadding)
            }
            .background(Color(.systemGroupedBackground))
            .safeAreaInset(edge: .bottom) { buttons }
            .navigationTitle("Review Changes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                if let url = task?.prUrl.flatMap(URL.init(string:)) {
                    ToolbarItem(placement: .primaryAction) { Link("Open on GitHub", destination: url).font(.subheadline) }
                }
            }
            .task { await load() }
        }
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            diff = try await client.diff(taskId)
        } catch {
            loadError = error.localizedDescription
        }
    }

    // MARK: - Summary

    private func summaryCell(_ task: AgentTask) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Avatar(agentName: task.activeAgent, size: 40)
            VStack(alignment: .leading, spacing: 3) {
                Text(task.title).font(.headline)
                if let summary = task.summary { Text(summary).font(.subheadline).foregroundStyle(.secondary) }
                HStack(spacing: 5) {
                    Circle().fill(task.testsStatus == "failed" ? Theme.statusNeedsYou : Theme.statusReady)
                        .frame(width: Theme.statusDot, height: Theme.statusDot)
                    Text(statusSummary(task))
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: Theme.cardRadius))
    }

    private func statusSummary(_ task: AgentTask) -> String {
        let tests = switch task.testsStatus {
        case "passed": "Tests passing"
        case "failed": "Tests failing"
        default: "Tests not run"
        }
        let stats = diff?.stats ?? task.stats
        return stats.map { "\(tests) · +\($0.additions) −\($0.deletions)" } ?? tests
    }

    // MARK: - File picker: segmented for ≤ 4 files, chips otherwise

    @ViewBuilder
    private func filePicker(_ files: [DiffFile]) -> some View {
        let selection = Binding(get: { selectedFile?.path ?? "" }, set: { selectedPath = $0 })
        if files.count <= 4 {
            Picker("File", selection: selection) {
                ForEach(files) { Text($0.fileName).tag($0.path) }
            }
            .pickerStyle(.segmented)
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(files) { file in
                        let isOn = file.path == selectedFile?.path
                        Button { selectedPath = file.path } label: {
                            HStack(spacing: 4) {
                                Text(file.fileName)
                                Text("+\(file.additions) −\(file.deletions)").foregroundStyle(.secondary)
                            }
                            .font(.footnote)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(isOn ? Theme.accentTint : Color(.tertiarySystemFill), in: Capsule())
                            .foregroundStyle(isOn ? Theme.link : .primary)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    // MARK: - Bottom buttons

    @ViewBuilder
    private var buttons: some View {
        if let task, task.status == .inReview || task.status == .conflicted {
            VStack(spacing: 8) {
                if task.status == .conflicted {
                    bigButton("Fix Conflicts", filled: true) { Task { await model.perform(.fixConflicts, on: taskId); dismiss() } }
                } else {
                    bigButton("Merge PR", filled: true) { actions.mergeRequested = taskId }
                }
                bigButton("Keep Going", filled: false) {
                    dismiss()
                    onKeepGoing()
                }
                Button("Reject Changes", role: .destructive) { actions.confirmReject = taskId; dismiss() }
                    .frame(minHeight: 44)
            }
            .padding(.horizontal, Theme.screenPadding)
            .padding(.top, 8)
            .background(.bar)
        }
    }

    private func bigButton(_ title: String, filled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 50)
                .foregroundStyle(filled ? Color.white : Theme.link)
                .background(filled ? Theme.accent : Theme.accentTint, in: RoundedRectangle(cornerRadius: Theme.buttonRadius, style: .continuous))
        }
    }
}

/// One file's hunks: line number, +/− sign, code. Scrolls sideways; never wraps.
struct DiffCell: View {
    let file: DiffFile

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(file.oldPath.map { "\($0) → \(file.path)" } ?? file.path)
                .font(Theme.code.weight(.semibold))
                .padding(10)
            Divider()
            if file.binary {
                Text("Binary file changed").font(Theme.code).foregroundStyle(.secondary).padding(10)
            } else {
                // One horizontal scroll for the whole file, so all lines move together.
                ScrollView(.horizontal) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(file.hunks.enumerated()), id: \.offset) { _, hunk in
                            Text(hunk.header)
                                .font(Theme.code)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                            ForEach(Array(hunk.lines.enumerated()), id: \.offset) { _, line in
                                DiffLineRow(line: line)
                            }
                        }
                    }
                }
            }
        }
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: Theme.cardRadius))
        .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius))
    }
}

struct DiffLineRow: View {
    let line: DiffLine

    var body: some View {
        HStack(spacing: 0) {
            Text(line.newLine.map(String.init) ?? line.oldLine.map(String.init) ?? "")
                .frame(width: 36, alignment: .trailing)
                .foregroundStyle(.secondary)
            Text(sign).frame(width: 18)
            Text(line.text.isEmpty ? " " : line.text)
                .fixedSize() // keep long lines on one line (the ScrollView scrolls them)
            Spacer(minLength: 10)
        }
        .font(Theme.code)
        .foregroundStyle(textColor)
        .padding(.vertical, 1)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        .background(background)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private var sign: String {
        switch line.type {
        case .add: "+"
        case .del: "−"
        case .context: " "
        }
    }

    private var textColor: Color {
        switch line.type {
        case .add: Theme.diffAddedText
        case .del: Theme.diffRemovedText
        case .context: Theme.diffContextText
        }
    }

    private var background: Color {
        switch line.type {
        case .add: Theme.diffAddedBackground
        case .del: Theme.diffRemovedBackground
        case .context: .clear
        }
    }

    /// DESIGN.md: VoiceOver reads "Added line 43: …".
    private var accessibilityText: String {
        switch line.type {
        case .add: "Added line \(line.newLine ?? 0): \(line.text)"
        case .del: "Removed line \(line.oldLine ?? 0): \(line.text)"
        case .context: "Line \(line.newLine ?? 0): \(line.text)"
        }
    }
}
