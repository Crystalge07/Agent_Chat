//
//  Components.swift
//  AgentChatMac
//
//  Small building blocks that give the Mac windows the iPhone app's look:
//  grey-gradient avatars, muted status dots, rounded cards on a grouped
//  background, and iOS-style filled / tinted buttons. Each one mirrors a
//  piece of DESIGN.md, so the two apps read as one product.
//

import SwiftUI

// MARK: - Avatar

/// A circle with white initials on the grey Contacts-style gradient.
/// Agents get "C" / "Cu" / "Cx" (DESIGN.md); repos get their initials.
struct Avatar: View {
    let initials: String
    var size: CGFloat = Theme.avatarRow

    var body: some View {
        Circle()
            .fill(Theme.avatarGradient)
            .frame(width: size, height: size)
            .overlay(
                Text(initials)
                    // Scale the letters with the circle so small avatars stay readable.
                    .font(.system(size: size * 0.4, weight: .semibold))
                    .foregroundStyle(.white)
            )
            .accessibilityHidden(true) // the name next to it says the same thing
    }

    /// Initials for an agent name from the server ("claude" → "C").
    static func agentInitials(_ agent: String?) -> String {
        switch agent {
        case "claude": "C"
        case "cursor": "Cu"
        case "codex": "Cx"
        default: "A"
        }
    }

    /// "Hope Drone" → "HD" (same rule as Repo.initials on iOS).
    static func repoInitials(_ name: String) -> String {
        let words = name.split(whereSeparator: { $0 == " " || $0 == "-" || $0 == "_" })
        return String(words.prefix(2).compactMap(\.first)).uppercased()
    }
}

// MARK: - Status line

/// "● Running" in grey text with a small colored dot (never colored text,
/// never a big pill: DESIGN.md "Status dots"). No color = no dot.
struct StatusLine: View {
    let text: String
    let color: Color?

    var body: some View {
        HStack(spacing: 5) {
            if let color {
                Circle().fill(color).frame(width: Theme.statusDot, height: Theme.statusDot)
            }
            Text(text)
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }
}

extension TaskInfo {
    /// The words + dot color for this task, matching the iPhone's status lines.
    var statusLabel: (text: String, color: Color?) {
        switch status {
        case "running": ("Running", Theme.statusRunning)
        case "queued": ("Queued", Theme.statusRunning)
        case "waiting_on_user": ("Needs you", Theme.statusNeedsYou)
        case "conflicted": ("Conflicts with main", Theme.statusNeedsYou)
        case "in_review": ("Ready for review", Theme.statusReady)
        default: (status.replacingOccurrences(of: "_", with: " ").capitalized, nil)
        }
    }
}

// MARK: - Cards

/// A rounded white (dark: #1C1C1E) card, like an iOS grouped section.
/// `@ViewBuilder` lets callers pass several views as the content, the same
/// way you write the inside of a VStack.
struct Card<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    }
}

/// The small grey caps title above a card ("WORKING NOW"), like iOS Settings.
struct SectionTitle: View {
    let text: String

    var body: some View {
        Text(text.uppercased())
            .font(.caption)
            .foregroundStyle(.secondary)
            .padding(.leading, 12)
            .padding(.bottom, 4)
    }
}

/// A 0.5pt hairline, inset so it starts after the avatar (DESIGN.md section 3).
struct RowSeparator: View {
    var inset: CGFloat = 0

    var body: some View {
        Rectangle()
            .fill(Theme.separator)
            .frame(height: 0.5)
            .padding(.leading, inset)
    }
}

// MARK: - Buttons

/// iOS-style buttons instead of the default macOS bezel buttons.
/// A `ButtonStyle` controls how every button using it looks; `configuration`
/// tells us the label and whether it's being pressed right now.
struct PillButtonStyle: ButtonStyle {
    enum Kind { case filled, tinted, plain, destructive }
    var kind: Kind = .filled

    // Reads whether the button is disabled (e.g. no project folder yet).
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: kind == .filled ? .semibold : .medium))
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .foregroundStyle(foreground)
            .background(background, in: RoundedRectangle(cornerRadius: Theme.buttonRadius, style: .continuous))
            .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
            .contentShape(Rectangle()) // the whole pill is clickable, not just the text
    }

    private var foreground: Color {
        switch kind {
        case .filled: .white
        case .tinted, .plain: Theme.link
        case .destructive: .red
        }
    }

    private var background: Color {
        switch kind {
        case .filled: Theme.accent
        case .tinted: Theme.accentTint
        case .plain, .destructive: .clear
        }
    }
}

extension ButtonStyle where Self == PillButtonStyle {
    /// Lets call sites write `.buttonStyle(.pill(.tinted))`.
    static func pill(_ kind: PillButtonStyle.Kind = .filled) -> PillButtonStyle { PillButtonStyle(kind: kind) }
}
