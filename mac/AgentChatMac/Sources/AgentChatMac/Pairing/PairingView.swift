//
//  PairingView.swift
//  AgentChatMac
//
//  Connect the iPhone without typing: scan this QR code with the iPhone
//  Camera. It encodes
//
//    agentchat://pair?url=http://Crystals-MacBook-Air.local:3000&token=…
//
//  which opens the AgentChat app; it asks you to confirm, then saves the
//  server URL and token (into the Keychain), the same as typing them into
//  Settings.
//
//  The code contains the server's AUTH_TOKEN, so it's hidden until you click
//  "Show code", and only shown in this window you opened yourself.
//

import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

struct PairingView: View {
    let config: ServerConfig?
    @State private var addresses: [NetworkAddress] = NetworkAddress.current()
    @State private var selected: String = ""
    @State private var revealed = false

    var body: some View {
        VStack(spacing: 16) {
            VStack(spacing: 4) {
                Text("Connect your iPhone").font(.system(size: 24, weight: .bold))
                Text("Point the iPhone Camera at the code, then tap the AgentChat banner.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            if let config, let token = config.authToken {
                Picker("Phone reaches this Mac at", selection: $selected) {
                    ForEach(addresses) { address in
                        Text("\(address.host)  ·  \(address.label)").tag(address.host)
                    }
                }
                .frame(maxWidth: 420)

                let url = serverURL(config)
                ZStack {
                    if let image = QRCode.image(for: pairLink(serverURL: url, token: token)) {
                        Image(nsImage: image)
                            .interpolation(.none) // keep the QR squares sharp when scaled up
                            .resizable()
                            .frame(width: 220, height: 220)
                            .blur(radius: revealed ? 0 : 14)
                            .accessibilityLabel("Pairing QR code")
                    }
                    if !revealed {
                        Button("Show Code") { revealed = true }
                            .buttonStyle(.pill(.filled))
                            .keyboardShortcut(.defaultAction)
                    }
                }
                .padding(14)
                // Always white, even in dark mode: phone cameras read dark-on-light QR codes best.
                .background(Color.white, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))

                Text(url).font(Theme.code).foregroundStyle(.secondary).textSelection(.enabled)

                Card {
                    Label("The code includes your server token. Anyone who scans it can use your agents.", systemImage: "lock.fill")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .padding(12)
                }
                .frame(maxWidth: 420)
            } else {
                Card {
                    Text("Set AUTH_TOKEN in server/.env first. The phone needs it to connect.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .padding(14)
                }
            }
        }
        .padding(24)
        .padding(.top, 16) // room for the traffic lights (transparent title bar)
        .frame(minWidth: 480, maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.groupedBackground)
        .onAppear {
            addresses = NetworkAddress.current()
            if selected.isEmpty { selected = addresses.first?.host ?? "localhost" }
        }
    }

    /// http://<chosen host>:<port>, with IPv6 literals in brackets.
    private func serverURL(_ config: ServerConfig) -> String {
        let host = selected.contains(":") ? "[\(selected)]" : selected
        return "http://\(host):\(config.port)"
    }

    private func pairLink(serverURL: String, token: String) -> String {
        var components = URLComponents()
        components.scheme = "agentchat"
        components.host = "pair"
        // URLComponents percent-encodes the values, so ":" and "/" in the URL are safe.
        components.queryItems = [URLQueryItem(name: "url", value: serverURL), URLQueryItem(name: "token", value: token)]
        return components.string ?? ""
    }
}

enum QRCode {
    /// A crisp black-on-white QR image (Core Image's built-in generator).
    static func image(for text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M" // survives a slightly blurry phone camera
        guard let output = filter.outputImage else { return nil }
        // The raw output is 1 point per module; scale up before rendering.
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        let rep = NSCIImageRep(ciImage: scaled)
        let image = NSImage(size: rep.size)
        image.addRepresentation(rep)
        return image
    }
}
