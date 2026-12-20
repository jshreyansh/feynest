import CryptoKit
import Foundation
import UIKit

// The Swift side of shared/relay-protocol.ts. Keep the two in step.
//
// The phone holds one WebSocket to its Mac's room on the Feynest relay. The
// first frame is a hello signed with the phone's relay key; the first time,
// it also carries the one-time invite from the QR code. After that the relay
// only moves sealed boxes between the phone and its Mac, keeps a short queue
// while one side is away, and wakes the phone with an Apple push.

enum RelayProtocol {
    static let version = 1

    static func helloSigningString(roomId: String, role: String, ts: Int64) -> String {
        ["feynest-relay-hello-v1", roomId, role, String(ts)].joined(separator: "\n")
    }

    static func connectURL(relayUrl: String, roomId: String) -> URL? {
        var base = relayUrl
        while base.hasSuffix("/") { base.removeLast() }
        guard base.hasPrefix("https://") else { return nil }
        return URL(string: "wss://" + base.dropFirst("https://".count) + "/v1/rooms/\(roomId)/connect")
    }

    /// Close codes from the relay.
    static let replaced = 4001, badHello = 4002, notPaired = 4003, removed = 4004
}

extension Data {
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

/// One connection to a Mac's room. It reconnects by itself until stopped.
@MainActor
final class Relay {
    enum State: Equatable {
        case connecting
        case live
        /// The room turned this phone away for good: the invite was used or ran
        /// out, or the Mac removed the phone. Reconnecting won't help.
        case refused(String)
        case stopped
    }

    let roomId: String
    private let url: URL
    private var invite: String?
    private let key: P256.Signing.PrivateKey
    private let onWire: (MobileWire) -> Void
    private let onState: (State) -> Void
    private let onMacOnline: (Bool) -> Void

    private let session = URLSession(configuration: .default)
    private var task: URLSessionWebSocketTask?
    private var generation = 0
    private var welcomed = false
    private var running = false
    private var outbox: [String] = []
    private var backoff: Double = 1
    private var pinger: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var pushToken: (token: String, sandbox: Bool)?

    init(relayUrl: String, roomId: String, invite: String?, key: P256.Signing.PrivateKey,
         onWire: @escaping (MobileWire) -> Void, onState: @escaping (State) -> Void, onMacOnline: @escaping (Bool) -> Void) throws {
        guard roomId.count == 43, let url = RelayProtocol.connectURL(relayUrl: relayUrl, roomId: roomId) else { throw LinkError.badRelay }
        self.url = url
        self.roomId = roomId
        self.invite = invite
        self.key = key
        self.onWire = onWire
        self.onState = onState
        self.onMacOnline = onMacOnline
    }

    func start() {
        guard !running else { return }
        running = true
        open()
    }

    func stop() {
        running = false
        generation += 1
        retry?.cancel()
        pinger?.cancel()
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        welcomed = false
        onState(.stopped)
    }

    /// Sends a message to the Mac. Held until the room lets the phone in.
    func send(_ wire: MobileWire) throws {
        let data = try JSONEncoder().encode(wire)
        let frame = "{\"t\":\"send\",\"to\":\"mac\",\"wire\":" + String(decoding: data, as: UTF8.self) + "}"
        if welcomed { transmit(frame) } else if outbox.count < 200 { outbox.append(frame) }
    }

    /// Where Apple push reaches this phone. Sent now if connected, and on every reconnect.
    func setPushToken(_ token: String, sandbox: Bool) {
        pushToken = (token, sandbox)
        if welcomed { sendPushToken() }
    }

    // MARK: Connection

    private func open() {
        guard running else { return }
        generation += 1
        let gen = generation
        welcomed = false
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 1_000_000
        self.task = task
        task.resume()
        onState(.connecting)
        do {
            transmit(try hello(), on: task)
        } catch {
            refuse("This phone's relay key couldn't sign in.")
            return
        }
        Task { await self.listen(task, gen: gen) }
    }

    private func hello() throws -> String {
        let ts = Int64(Date().timeIntervalSince1970 * 1000)
        let message = Data(RelayProtocol.helloSigningString(roomId: roomId, role: "device", ts: ts).utf8)
        let sig = try key.signature(for: message).rawRepresentation.base64URL
        var frame: [String: Any] = [
            "t": "hello", "v": RelayProtocol.version, "role": "device",
            "key": key.publicKey.derRepresentation.base64URL, "ts": ts, "sig": sig,
            "name": String(UIDevice.current.name.prefix(64)), "kind": "phone",
        ]
        if let invite { frame["invite"] = invite }
        return String(decoding: try JSONSerialization.data(withJSONObject: frame), as: UTF8.self)
    }

    private func listen(_ task: URLSessionWebSocketTask, gen: Int) async {
        while true {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await task.receive()
            } catch {
                guard gen == generation else { return }
                dropped(closeCode: task.closeCode.rawValue)
                return
            }
            guard gen == generation else { return }
            switch message {
            case .string(let text): handle(text)
            case .data(let data): handle(String(decoding: data, as: UTF8.self))
            @unknown default: break
            }
        }
    }

    private func handle(_ text: String) {
        guard text != "pong", let data = text.data(using: .utf8),
              let frame = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let t = frame["t"] as? String else { return }
        switch t {
        case "welcome":
            welcomed = true
            backoff = 1
            invite = nil // used up: from now on the room knows this phone
            onState(.live)
            onMacOnline(frame["macOnline"] as? Bool ?? false)
            let waiting = outbox
            outbox.removeAll()
            waiting.forEach { transmit($0) }
            sendPushToken()
            startPinging()
        case "recv":
            guard let body = frame["wire"], let json = try? JSONSerialization.data(withJSONObject: body),
                  let wire = try? JSONDecoder().decode(MobileWire.self, from: json) else { return }
            onWire(wire)
        case "presence" where frame["id"] as? String == "mac":
            onMacOnline(frame["online"] as? Bool ?? false)
        case "removed":
            refuse("Your Mac removed this phone. Pair again from Feynest's Settings > Phone.")
        case "error":
            switch frame["code"] as? String {
            case "not_paired", "unknown_device": refuse(notPairedWords)
            default: break
            }
        default: break
        }
    }

    private var notPairedWords: String {
        invite == nil
            ? "Your Mac doesn't know this phone any more. Pair again from Feynest's Settings > Phone."
            : "That pairing code was already used or has expired. Make a new one on your Mac."
    }

    private func refuse(_ why: String) {
        running = false
        generation += 1
        retry?.cancel()
        pinger?.cancel()
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        welcomed = false
        onState(.refused(why))
    }

    private func dropped(closeCode: Int) {
        pinger?.cancel()
        welcomed = false
        task = nil
        guard running else { return }
        if closeCode == RelayProtocol.notPaired || closeCode == RelayProtocol.removed {
            refuse(notPairedWords)
            return
        }
        onState(.connecting)
        // A clock far off makes the hello stale; give it longer before trying again.
        let wait = closeCode == RelayProtocol.badHello ? 60 : backoff
        backoff = min(backoff * 2, 30)
        retry?.cancel()
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled else { return }
            self?.open()
        }
    }

    private func startPinging() {
        pinger?.cancel()
        pinger = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(25))
                guard !Task.isCancelled else { return }
                self?.transmit("ping")
            }
        }
    }

    private func sendPushToken() {
        guard let pushToken else { return }
        transmit("{\"t\":\"apns\",\"token\":\"\(pushToken.token)\",\"sandbox\":\(pushToken.sandbox)}")
    }

    private func transmit(_ text: String, on given: URLSessionWebSocketTask? = nil) {
        guard let task = given ?? task else { return }
        task.send(.string(text)) { _ in }
    }
}
