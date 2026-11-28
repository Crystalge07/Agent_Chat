//
//  SettingsView.swift
//  AgentChat
//
//  Server URL + token (Keychain), a connection test, ntfy topic, per-repo
//  default agents, appearance, and Stop all (DESIGN.md 4.5).
//

import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage(SettingsKeys.appearance) private var appearance = "system"
    @AppStorage(SettingsKeys.ntfyTopic) private var ntfyTopic = ""

    // Edited locally; saved when you tap Save (so a half-typed URL isn't used).
    @State private var serverURL = ""
    @State private var token = ""
    @State private var testResult: String?
    @State private var testing = false

    // Which text field has the keyboard. Lets a tap anywhere on a row
    // focus that row's field, not just a tap on the text itself.
    @FocusState private var focusedField: Field?
    private enum Field { case serverURL, token }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    // The placeholder must be `Text(verbatim:)`. A plain string
                    // literal is a LocalizedStringKey, which SwiftUI parses as
                    // Markdown, and the URL becomes a tappable *link*. While the
                    // field is empty, taps then hit that link instead of focusing
                    // the field, so it can't be edited. Verbatim text is never parsed.
                    TextField("Server URL", text: $serverURL, prompt: Text(verbatim: "http://192.168.1.20:3000"))
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .serverURL)
                        .tapToFocusWholeRow { focusedField = .serverURL }
                    SecureField("Token", text: $token)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .token)
                        .tapToFocusWholeRow { focusedField = .token }
                    Button {
                        Task { await test() }
                    } label: {
                        HStack {
                            Text("Test connection")
                            Spacer()
                            if testing { ProgressView() } else if let testResult { Text(testResult).foregroundStyle(.secondary) }
                        }
                    }
                } header: {
                    Text("Server")
                } footer: {
                    Text("Your laptop's address on the same Wi-Fi (System Settings → Wi-Fi → Details), or its Tailscale IP. The token is AUTH_TOKEN from server/.env and is stored in the Keychain.")
                }

                Section {
                    TextField("ntfy topic", text: $ntfyTopic)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if !ntfyTopic.isEmpty, let url = URL(string: "https://ntfy.sh/\(ntfyTopic)") {
                        Link("Open topic in ntfy", destination: url)
                    }
                } header: {
                    Text("Notifications")
                } footer: {
                    Text("Install the free ntfy app and subscribe to the same NTFY_TOPIC as server/.env. Tapping a notification opens the task here.")
                }

                if !model.repos.isEmpty {
                    Section {
                        ForEach(model.repos) { repo in
                            LabeledContent(repo.displayName, value: Agent(rawValue: repo.defaultAgent)?.displayName ?? repo.defaultAgent)
                        }
                    } header: {
                        Text("Default agent per repo")
                    } footer: {
                        Text("Used when a message has no @mention. Change it with \"defaultAgent\" in server/repos.json.")
                    }
                }

                Section("Appearance") {
                    Picker("Appearance", selection: $appearance) {
                        Text("System").tag("system")
                        Text("Light").tag("light")
                        Text("Dark").tag("dark")
                    }
                    .pickerStyle(.segmented)
                }

                Section {
                    Button("Stop all agents", role: .destructive) { Task { await model.stopAll() } }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        save()
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
            .onAppear {
                serverURL = model.serverURL
                token = model.token
            }
        }
    }

    private func save() {
        model.serverURL = serverURL.trimmingCharacters(in: .whitespaces)
        model.token = token.trimmingCharacters(in: .whitespaces)
        Task { await model.connect() }
    }

    private func test() async {
        testing = true
        defer { testing = false }
        guard let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme != nil else {
            testResult = "Invalid URL"
            return
        }
        let client = APIClient(baseURL: url, token: token.trimmingCharacters(in: .whitespaces))
        do {
            // /health checks reachability; /repos checks the token.
            _ = try await client.health()
            let repos = try await client.repos()
            testResult = "Connected · \(repos.count) repos"
        } catch {
            testResult = error.localizedDescription
        }
    }
}

private extension View {
    /// Stretches the field across the row and makes that whole area tappable.
    /// `contentShape` matters: without it, the empty space beside the text
    /// isn't hit-testable, so taps there would do nothing.
    func tapToFocusWholeRow(_ focus: @escaping () -> Void) -> some View {
        frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture(perform: focus)
    }
}
