//
//  Avatar.swift
//  AgentChat
//
//  Contact-style circle avatars (DESIGN.md "Avatars"): grey gradient with
//  white initials, or the agent's logo if it's in Assets.xcassets.
//

import SwiftUI
import UIKit

struct Avatar: View {
    let initials: String
    var logoAsset: String? = nil
    var size: CGFloat = Theme.avatarList

    var body: some View {
        Group {
            // UIImage(named:) returns nil when the asset isn't there, which
            // is our "fall back to initials" check.
            if let logoAsset, let image = UIImage(named: logoAsset) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Circle()
                    .fill(Theme.avatarGradient)
                    .overlay(
                        Text(initials)
                            .font(.system(size: size * 0.4, weight: .semibold))
                            .foregroundStyle(.white)
                            .minimumScaleFactor(0.5)
                    )
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true) // the name next to it says who it is
    }
}

extension Avatar {
    /// Avatar for a message author or agent name ("claude").
    init(agentName: String?, size: CGFloat) {
        let agent = agentName.flatMap(Agent.init(rawValue:))
        self.init(initials: agent?.initials ?? "?", logoAsset: agent?.logoAsset, size: size)
    }
}

/// Status = grey text + a small colored dot, never colored text (DESIGN.md).
struct StatusLine: View {
    let status: String
    var startedAt: Double? = nil
    var extra: String? = nil

    var body: some View {
        if let label {
            HStack(spacing: 5) {
                if let color {
                    Circle().fill(color).frame(width: Theme.statusDot, height: Theme.statusDot)
                }
                // TimelineView re-renders every minute so "Running · 6m" stays current.
                TimelineView(.periodic(from: .now, by: 60)) { context in
                    Text([label + runningFor(at: context.date), extra].compactMap { $0 }.joined(separator: " · "))
                }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
    }

    private var label: String? {
        switch status {
        case "in_review": "Ready for review"
        case "waiting_on_user": "Needs you"
        case "running": "Running"
        case "queued": "Queued"
        case "conflicted": "Conflicts with main"
        case "error": "Error"
        case "stopped": "Stopped"
        default: nil // idle / merged / done / rejected: no status line
        }
    }

    private var color: Color? {
        switch status {
        case "in_review": Theme.statusReady
        case "waiting_on_user", "conflicted": Theme.statusNeedsYou
        case "running", "queued": Theme.statusRunning
        case "error": .red
        default: nil
        }
    }

    private func runningFor(at now: Date) -> String {
        guard status == "running", let startedAt else { return "" }
        let minutes = Int(now.timeIntervalSince1970 - startedAt / 1000) / 60
        return minutes > 0 ? " · \(minutes)m" : ""
    }
}

/// "**Today** 8:24 PM" style label (first word semibold).
struct TimestampLabel: View {
    let date: Date
    var prefix: String? = nil

    var body: some View {
        let (day, time) = Self.parts(date)
        (Text(prefix ?? day).fontWeight(.semibold) + Text(" \(time)"))
            .font(.caption2)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
    }

    static func parts(_ date: Date) -> (String, String) {
        let time = date.formatted(date: .omitted, time: .shortened)
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return ("Today", time) }
        if calendar.isDateInYesterday(date) { return ("Yesterday", time) }
        return (date.formatted(.dateTime.weekday(.abbreviated).month().day()), time)
    }

    /// Short time for the conversation list ("8:31 PM", "Yesterday", "Mon").
    static func short(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        return date.formatted(.dateTime.month(.defaultDigits).day())
    }
}
