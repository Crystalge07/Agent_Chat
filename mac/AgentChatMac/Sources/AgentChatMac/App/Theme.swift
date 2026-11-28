//
//  Theme.swift
//  AgentChatMac
//
//  The Mac app's copy of the iPhone app's "clean iMessage" look
//  (ios/AgentChat/AgentChat/Theme.swift and DESIGN.md), so both apps feel
//  like the same product. Same hex values, same names; keep them in sync.
//
//  Why a copy instead of sharing the iOS file: that one is built on UIKit's
//  UIColor, which doesn't exist on the Mac. Here the same colors are built
//  on AppKit's NSColor.
//
//  Rule (same as iOS): use system colors when Apple has one; this file only
//  holds what Apple doesn't (bubbles, status dots, avatar gradient, the
//  iOS-style grouped background that macOS lacks).
//

import AppKit
import SwiftUI

enum Theme {

    // MARK: - Helper: one color that changes with light/dark mode

    /// A Color that picks `light` or `dark` based on the window's appearance.
    /// NSColor's dynamic provider is asked again whenever the appearance
    /// changes, so switching macOS to dark mode recolors everything live.
    static func adaptive(light: String, dark: String) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            // bestMatch picks whichever of the two the current appearance is closer to.
            let isDark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            return NSColor(hex: isDark ? dark : light)
        })
    }

    // MARK: - Backgrounds (iOS-style; macOS's own greys look different)

    /// Behind everything, like iOS Settings / sheets: #F2F2F7 light, black dark.
    static let groupedBackground = adaptive(light: "#F2F2F7", dark: "#000000")

    /// Rounded cards sitting on the grouped background.
    static let card = adaptive(light: "#FFFFFF", dark: "#1C1C1E")

    /// Plain chat background (behind bubbles).
    static let chatBackground = adaptive(light: "#FFFFFF", dark: "#000000")

    /// Hairlines between rows inside a card.
    static let separator = adaptive(light: "#C6C6C8", dark: "#38383A")

    // MARK: - Accent + bubbles

    /// The blue for my bubbles and main buttons (white text on it passes 4.5:1).
    static let accent = Color(nsColor: NSColor(hex: "#0A6CFF"))

    /// Link / text-button blue, lighter in dark mode so it reads on black.
    static let link = adaptive(light: "#0A6CFF", dark: "#3B8CFF")

    /// Pale blue behind secondary buttons ("Restart", "Connect iPhone").
    static let accentTint = adaptive(light: "#E3EEFF", dark: "#0F2747")

    /// Grey bubble for agent messages.
    static let receivedBubble = adaptive(light: "#E9E9EB", dark: "#26262A")

    // MARK: - Status dots (small + muted on purpose)

    static let statusReady = adaptive(light: "#4FA36B", dark: "#5FBF7C")
    static let statusNeedsYou = adaptive(light: "#D49A3A", dark: "#E0AB4E")
    static let statusRunning = adaptive(light: "#5B8BE0", dark: "#6E9BF0")

    // MARK: - Edit previews (same as the iOS diff colors)

    static let diffAddedText = adaptive(light: "#1D5A33", dark: "#A3E4B5")
    static let diffRemovedText = adaptive(light: "#8A1F1F", dark: "#F4AFAF")

    // MARK: - Avatars

    /// Grey gradient like the iOS Contacts placeholder.
    static let avatarGradient = LinearGradient(
        colors: [Color(nsColor: NSColor(hex: "#6E7179")), Color(nsColor: NSColor(hex: "#54575E"))],
        startPoint: .top,
        endPoint: .bottom
    )

    // MARK: - Sizes (DESIGN.md section 3, scaled for the Mac)
    // Mac text is smaller than iPhone text (13pt body vs 17pt), so radii and
    // avatars shrink a little to keep the same proportions.

    static let windowPadding: CGFloat = 20
    static let bubbleRadius: CGFloat = 16
    static let cardRadius: CGFloat = 12
    static let buttonRadius: CGFloat = 10
    static let avatarRow: CGFloat = 36
    static let avatarBubble: CGFloat = 24
    static let statusDot: CGFloat = 7
    static let bubbleText = Font.system(size: 14)
    static let code = Font.system(size: 12, design: .monospaced)
}

// MARK: - NSColor from a hex string

extension NSColor {
    /// "#RRGGBB" → NSColor, so values match DESIGN.md exactly.
    convenience init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)
        let r = CGFloat((value >> 16) & 0xFF) / 255
        let g = CGFloat((value >> 8) & 0xFF) / 255
        let b = CGFloat(value & 0xFF) / 255
        // sRGB: the color space the hex values in DESIGN.md are written in.
        self.init(srgbRed: r, green: g, blue: b, alpha: 1)
    }
}
