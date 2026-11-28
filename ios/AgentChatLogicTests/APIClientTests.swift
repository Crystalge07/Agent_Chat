//
//  APIClientTests.swift
//  AgentChatLogicTests
//
//  Checks what APIClient actually puts on the wire (method, path, token,
//  query, body) and how it turns server failures into messages the app can
//  show. No real server is involved: a fake network layer answers instead.
//
//  How the fake works: `URLProtocol` is Foundation's plug-in point for
//  handling URL requests. Registering a subclass with
//  `URLProtocol.registerClass` makes URLSession.shared (which APIClient uses)
//  ask it first. Ours records each request and replies with a canned
//  response, so the tests run instantly and offline.
//

import Foundation
import Testing
@testable import AgentChatLogic

// `.serialized`: these tests share one fake network, so they run one at a
// time instead of in parallel (Swift Testing's default).
@Suite("APIClient", .serialized)
struct APIClientTests {
    let api = APIClient(baseURL: URL(string: "http://mac.local:3000")!, token: "test-token")

    @Test("sends the bearer token and parses GET /repos")
    func repos() async throws {
        let recorded = try await FakeServer.reply(200, Fixtures.reposJSON) {
            let repos = try await api.repos()
            #expect(repos.map(\.id) == ["hope-drone", "sandbox"])
        }
        #expect(recorded.httpMethod == "GET")
        #expect(recorded.url?.absoluteString == "http://mac.local:3000/repos")
        #expect(recorded.value(forHTTPHeaderField: "Authorization") == "Bearer test-token")
    }

    @Test("pages messages with limit and before (as whole milliseconds)")
    func repoMessagesQuery() async throws {
        let page = #"{"messages":[],"tasks":[]}"#
        let recorded = try await FakeServer.reply(200, page) {
            _ = try await api.repoMessages("hope-drone", before: 1_764_360_000_000.0)
        }
        let components = try #require(recorded.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) })
        #expect(components.path == "/repos/hope-drone/messages")
        #expect(components.queryItems == [
            URLQueryItem(name: "limit", value: "80"),
            URLQueryItem(name: "before", value: "1764360000000"),
        ])
    }

    @Test("posts the message text as JSON")
    func sendToRepo() async throws {
        let reply = #"{"message":"# + Fixtures.messageJSON(author: "me", kind: "text")
            + #","task":"# + Fixtures.taskJSON(status: "queued") + "}"
        let recorded = try await FakeServer.reply(200, reply) {
            let result = try await api.sendToRepo("hope-drone", text: "@Claude raise the takeoff altitude")
            #expect(result.task.status == .queued)
        }
        #expect(recorded.httpMethod == "POST")
        #expect(recorded.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let body = try JSONDecoder().decode([String: String].self, from: try #require(recorded.bodyData))
        #expect(body == ["text": "@Claude raise the takeoff altitude"])
    }

    @Test("merge unwraps the { task } envelope")
    func merge() async throws {
        let recorded = try await FakeServer.reply(200, #"{"task":"# + Fixtures.taskJSON(status: "merged") + "}") {
            let task = try await api.merge("t_8f3k2a")
            #expect(task.status == .merged)
        }
        #expect(recorded.httpMethod == "POST")
        #expect(recorded.url?.path == "/tasks/t_8f3k2a/merge")
    }

    // `addRepo` sends exactly one source key, so the server knows whether to
    // clone from GitHub, clone a URL, or use a folder already on the Mac.
    @Test("addRepo sends the right source key", arguments: [
        (APIClient.RepoSource.github("me/hope-drone"), "github", "me/hope-drone"),
        (.url("https://github.com/me/x.git"), "url", "https://github.com/me/x.git"),
        (.path("/Users/me/code/x"), "path", "/Users/me/code/x"),
    ])
    func addRepo(source: APIClient.RepoSource, key: String, value: String) async throws {
        let recorded = try await FakeServer.reply(200, #"{"repoId":"x","cloned":false,"existing":true,"repo":null}"#) {
            _ = try await api.addRepo(source, cloneId: "c1")
        }
        let body = try JSONDecoder().decode([String: String].self, from: try #require(recorded.bodyData))
        #expect(body == ["cloneId": "c1", key: value])
        // Cloning a big repo is slow, so this call waits up to 10 minutes.
        #expect(recorded.timeoutInterval == 600)
    }

    @Test("401 tells me to check the token")
    func unauthorized() async throws {
        try await FakeServer.reply(401, #"{"error":"unauthorized"}"#) {
            await expectAPIError("Wrong token. Check Settings.") { _ = try await api.repos() }
        }
    }

    @Test("other errors show the server's message, then its error code, then the status")
    func serverErrors() async throws {
        try await FakeServer.reply(409, #"{"error":"task_error","message":"Task is still running."}"#) {
            await expectAPIError("Task is still running.") { _ = try await api.merge("t_1") }
        }
        try await FakeServer.reply(400, #"{"error":"bad_request"}"#) {
            await expectAPIError("bad_request") { _ = try await api.merge("t_1") }
        }
        try await FakeServer.reply(502, "<html>Bad Gateway</html>") {
            await expectAPIError("Server error (502)") { _ = try await api.merge("t_1") }
        }
    }

    @Test("a 200 with the wrong shape is reported, not crashed on")
    func badShape() async throws {
        try await FakeServer.reply(200, #"{"unexpected":true}"#) {
            do {
                _ = try await api.repos()
                Issue.record("expected an error")
            } catch let error as APIError {
                #expect(error.message.hasPrefix("Unexpected response from the server"))
            }
        }
    }

    @Test("the WebSocket URL follows the server URL's scheme", arguments: [
        ("http://mac.local:3000", "ws://mac.local:3000/ws"),
        ("https://mac.tailnet.ts.net", "wss://mac.tailnet.ts.net/ws"),
    ])
    func webSocketURL(base: String, expected: String) throws {
        let client = APIClient(baseURL: try #require(URL(string: base)), token: "t")
        #expect(client.webSocketURL?.absoluteString == expected)
    }
}

// MARK: - Helpers

/// Runs `body` and checks it throws an APIError with exactly this message.
func expectAPIError(_ message: String, _ body: () async throws -> Void) async {
    do {
        try await body()
        Issue.record("expected APIError(\"\(message)\")")
    } catch let error as APIError {
        #expect(error.message == message)
    } catch {
        Issue.record("expected APIError, got \(error)")
    }
}

/// The fake network. Each test sets the reply, runs the client, and gets back
/// the last request the client sent.
final class FakeServer: URLProtocol {
    // Shared state between the test and URLSession's background threads, so
    // it's guarded by a lock. `nonisolated(unsafe)` tells Swift's concurrency
    // checker "I'm handling thread safety myself" (that's what the lock is for).
    private nonisolated(unsafe) static var status = 200
    private nonisolated(unsafe) static var body = Data()
    private nonisolated(unsafe) static var lastRequest: URLRequest?
    private static let lock = NSLock()

    /// Answers every request with `status` + `json` while `run` executes,
    /// then returns the last request the client made.
    @discardableResult
    static func reply(_ status: Int, _ json: String, _ run: () async throws -> Void) async throws -> URLRequest {
        lock.withLock {
            self.status = status
            self.body = Data(json.utf8)
            self.lastRequest = nil
        }
        URLProtocol.registerClass(FakeServer.self)
        defer { URLProtocol.unregisterClass(FakeServer.self) }
        try await run()
        return try #require(lock.withLock { lastRequest }, "the client never sent a request")
    }

    // URLProtocol overrides: "can you handle this?" → yes, all of it.
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let (status, body) = Self.lock.withLock {
            Self.lastRequest = request
            return (Self.status, Self.body)
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

extension URLRequest {
    /// The request body. URLSession hands a URLProtocol the body as a stream
    /// rather than `httpBody`, so this reads whichever one is set.
    var bodyData: Data? {
        if let httpBody { return httpBody }
        guard let stream = httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }
}
