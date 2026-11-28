//
//  Keychain.swift
//  AgentChat
//
//  Stores the server's bearer token in the iOS Keychain (PRD section 9).
//  Why not UserDefaults? UserDefaults is a plain file in the app's sandbox;
//  the Keychain is encrypted by the OS and is the right place for secrets.
//
//  The Keychain API is old C-style: you describe the item as a dictionary
//  ("query") and call SecItem* functions that return a status code.
//

import Foundation
import Security

// `nonisolated`: this project makes every type @MainActor by default
// (SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor). Plain data/networking types
// don't touch the UI, and Siri (App Intents) / ActivityKit use them off the
// main thread, so they opt out of that default.

nonisolated enum Keychain {
    private static let service = "AgentChat"
    private static let account = "server-token"

    static func readToken() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        // `&result` passes a pointer so the function can fill it in.
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func saveToken(_ token: String) {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        // Simplest correct "upsert": delete any old item, then add the new one.
        SecItemDelete(base as CFDictionary)
        guard !token.isEmpty else { return }
        var item = base
        item[kSecValueData as String] = Data(token.utf8)
        // Readable after the first unlock since boot, so App Intents (Siri)
        // can use it while the phone is locked in your pocket.
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(item as CFDictionary, nil)
    }
}
