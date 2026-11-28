//
//  Theme.swift
//  AgentChat
//
//  All the custom colors and sizes for the "clean iMessage" look, in one place.
//  Why a single file: so every screen pulls from the same values, and changing
//  the look later means editing one file instead of hunting through views.
//
//  Rule: if Apple already has a system color for something (background, text,
//  separators), the views should use THAT instead of anything here, because system
//  colors switch for dark mode automatically. This file only holds the colors Apple
//  doesn't have (bubbles, status dots, diff lines, avatar gradient).
//

import SwiftUI
import UIKit

enum Theme {

    // MARK: - Helper: one color that changes with light/dark mode

    /// Makes a Color that picks `light` or `dark` based on the current appearance.
    /// We build it on UIColor's dynamic provider because SwiftUI's Color doesn't
    /// have a built-in "light value / dark value" initializer.
    static func adaptive(light: String, dark: String) -> Color {
        Color(UIColor { traits in
            // traits.userInterfaceStyle tells us if the phone is in dark mode right now
            traits.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light)
        })
    }

    // MARK: - Accent + bubbles

    /// The blue used for my sent bubbles, buttons and links.
    /// Slightly darker than Apple's default blue so white text on it passes contrast (4.5:1).
    static let accent = Color(UIColor(hex: "#0A6CFF"))

    /// Link/text-button blue. Lighter in dark mode so it stays readable on black.
    static let link = adaptive(light: "#0A6CFF", dark: "#3B8CFF")

    /// Pale blue background for secondary buttons like "Keep Going".
    static let accentTint = adaptive(light: "#E3EEFF", dark: "#0F2747")

    /// Grey bubble for messages from agents (same idea as received iMessages).
    static let receivedBubble = adaptive(light: "#E9E9EB", dark: "#26262A")

    // MARK: - Status dots (kept small + muted on purpose)

    /// Task is done and its PR is waiting for me to review.
    static let statusReady = adaptive(light: "#4FA36B", dark: "#5FBF7C")

    /// Agent asked me something, or the PR has a merge conflict. Either way I need to act.
    static let statusNeedsYou = adaptive(light: "#D49A3A", dark: "#E0AB4E")

    /// An agent is actively working on the task.
    static let statusRunning = adaptive(light: "#5B8BE0", dark: "#6E9BF0")

    // MARK: - Diff viewer

    /// Background + text for lines the agent added.
    static let diffAddedBackground = adaptive(light: "#E7F5EC", dark: "#12301C")
    static let diffAddedText = adaptive(light: "#1D5A33", dark: "#A3E4B5")

    /// Background + text for lines the agent removed.
    static let diffRemovedBackground = adaptive(light: "#FCEDED", dark: "#3A1618")
    static let diffRemovedText = adaptive(light: "#8A1F1F", dark: "#F4AFAF")

    /// Unchanged lines just get slightly softer text, no background.
    static let diffContextText = adaptive(light: "#3A3A3C", dark: "#C7C7CC")

    // MARK: - Avatars

    /// Grey gradient like the iOS Contacts placeholder. Used for repos, and for
    /// agents whose logo image isn't in the asset catalog.
    static let avatarGradient = LinearGradient(
        colors: [Color(UIColor(hex: "#6E7179")), Color(UIColor(hex: "#54575E"))],
        startPoint: .top,
        endPoint: .bottom
    )

    // MARK: - Sizes (from DESIGN.md section 3)

    static let screenPadding: CGFloat = 16
    static let bubbleRadius: CGFloat = 18
    static let cardRadius: CGFloat = 12
    static let buttonRadius: CGFloat = 14
    static let avatarList: CGFloat = 52      // conversation list rows
    static let avatarBubble: CGFloat = 28    // next to agent bubbles
    static let statusDot: CGFloat = 7        // the little status dot
    static let unreadDot: CGFloat = 10       // blue unread dot in the list

    /// Font for code + diffs (SF Mono).
    static let code = Font.system(size: 12, design: .monospaced)
}

// MARK: - UIColor from a hex string

extension UIColor {
    /// Lets us write colors as "#RRGGBB" so they match DESIGN.md exactly.
    convenience init(hex: String) {
        // strip the "#" and turn the rest into a number, e.g. "0A6CFF" -> 0x0A6CFF
        let cleaned = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)

        // pull out red, green, blue (each 0–255) and convert to 0–1 for UIColor
        let r = CGFloat((value >> 16) & 0xFF) / 255
        let g = CGFloat((value >> 8) & 0xFF) / 255
        let b = CGFloat(value & 0xFF) / 255
        self.init(red: r, green: g, blue: b, alpha: 1)
    }
}
