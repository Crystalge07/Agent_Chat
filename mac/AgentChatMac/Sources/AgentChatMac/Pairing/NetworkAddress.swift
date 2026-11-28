//
//  NetworkAddress.swift
//  AgentChatMac
//
//  The addresses an iPhone can use to reach this Mac, best first:
//    1. <LocalHostName>.local   works on Wi-Fi and on an IPv6-only hotspot (Bonjour)
//    2. Tailscale (100.x.y.z)   works from anywhere on your tailnet
//    3. Wi-Fi / Ethernet IPv4   works on the same network
//

import Foundation
import SystemConfiguration

struct NetworkAddress: Identifiable, Hashable {
    let host: String
    let label: String
    var id: String { host }

    static func current() -> [NetworkAddress] {
        var result: [NetworkAddress] = []
        // The Bonjour name, e.g. "Crystals-MacBook-Air" (System Settings → General → Sharing).
        if let name = SCDynamicStoreCopyLocalHostName(nil) as String? {
            result.append(NetworkAddress(host: "\(name).local", label: "Bonjour name (any network)"))
        }
        for (interface, ip) in ipv4Addresses() {
            // Tailscale hands out 100.64.0.0/10 addresses on a utun interface.
            if ip.hasPrefix("100."), interface.hasPrefix("utun") {
                result.append(NetworkAddress(host: ip, label: "Tailscale"))
            } else if interface.hasPrefix("en") {
                result.append(NetworkAddress(host: ip, label: "Wi-Fi / Ethernet (\(interface))"))
            }
        }
        // De-duplicate while keeping the order above.
        var seen = Set<String>()
        return result.filter { seen.insert($0.host).inserted }
    }

    /// (interface, address) for every non-loopback IPv4 address, via getifaddrs.
    /// getifaddrs is the C API behind `ifconfig`: it returns a linked list we walk.
    private static func ipv4Addresses() -> [(String, String)] {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return [] }
        defer { freeifaddrs(list) }

        var found: [(String, String)] = []
        for pointer in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let entry = pointer.pointee
            guard let addr = entry.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
            let flags = Int32(entry.ifa_flags)
            guard flags & IFF_UP != 0, flags & IFF_LOOPBACK == 0 else { continue }

            var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &buffer, socklen_t(buffer.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let ip = String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
            found.append((String(cString: entry.ifa_name), ip))
        }
        return found
    }
}
