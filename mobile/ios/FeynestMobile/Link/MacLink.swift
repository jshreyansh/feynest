import CryptoKit
import Foundation
import Observation
import UIKit

/// The Mac this phone is paired with: its id, its public key, and its room on the relay.
struct PairedMac: Codable, Hashable {
    var macId: String
    var macName: String
    var macAgreeKey: String
    var roomId: String
    var relayUrl: String
}

/// One manager's chat as the phone holds it.
struct ChatState: Hashable {
    var messages: [ChatLine] = []
    var running = false
    /// What the manager is saying right now, before its reply is done.
    var streaming = ""
    var asks: [MobileAsk] = []
}

/// Everything the phone knows about its Mac, and the only way to talk to it.
@MainActor
@Observable
final class MacLink {
    enum Connection: Equatable { case idle, connecting, live, failed(String) }

    private(set) var paired: PairedMac?
    private(set) var connection: Connection = .idle
    private(set) var managers: [MobileManager] = []
    private(set) var chats: [String: ChatState] = [:]
    private(set) var asks: [MobileAsk] = []
    /// Whether the Mac is connected to the relay right now. Messages sent while
    /// it's away wait on the relay until it's back.
    private(set) var macOnline = false
    /// A short line for the person when the Mac said no, cleared once seen.
    var notice: String?

    @ObservationIgnored private var relay: Relay?
    @ObservationIgnored private var key: SymmetricKey?
    @ObservationIgnored private var pairingWaiter: CheckedContinuation<MobileWire, Error>?
    @ObservationIgnored private var pushToken: String?
    @ObservationIgnored private var voiceWaiters: [String: CheckedContinuation<(readBack: String, token: String), Error>] = [:]
    private let keys = PhoneKeys.shared

    init() {
        if let data = Keychain.data("pairedMac"), let mac = try? JSONDecoder().decode(PairedMac.self, from: data) {
            paired = mac
        }
    }

    /// Opens this Mac's room on the relay. With an invite, the room adds this phone.
    private func openRelay(relayUrl: String, roomId: String, invite: String?) throws -> Relay {
        let relay = try Relay(
            relayUrl: relayUrl, roomId: roomId, invite: invite, key: keys.relayKey,
            onWire: { [weak self] wire in self?.receive(wire) },
            onState: { [weak self] state in self?.relayChanged(state) },
            onMacOnline: { [weak self] online in self?.macOnline = online }
        )
        if let pushToken { relay.setPushToken(pushToken, sandbox: Self.pushSandbox) }
        relay.start()
        return relay
    }

    private func relayChanged(_ state: Relay.State) {
        switch state {
        case .connecting: if paired != nil, connection != .live { connection = .connecting }
        case .live: if paired != nil { connection = .live }
        case .stopped: if paired != nil { connection = .idle }
        case .refused(let why):
            if pairingWaiter != nil { failPairing(LinkError.pairing(why)) } else { connection = .failed(why) }
        }
    }

    // MARK: Apple push

    /// Debug builds from Xcode get Apple's test push service; TestFlight and the App Store get the real one.
    #if DEBUG
    static let pushSandbox = true
    #else
    static let pushSandbox = false
    #endif

    /// Apple gave this phone a push address. The relay keeps it so the Mac can wake the phone.
    func setPushToken(_ token: String) {
        pushToken = token
        relay?.setPushToken(token, sandbox: Self.pushSandbox)
    }

    // MARK: Pairing

    /// Pairs with the Mac whose QR code the person scanned in Feynest's Settings > Phone.
    func pair(with mac: PairInvite) async throws {
        let code = Sealing.normaliseCode(mac.code)
        guard code.count == 9 else { throw LinkError.pairing("That QR code isn't a Feynest pairing code. Make a new one on your Mac.") }
        // A new pairing replaces the old one.
        self.relay?.stop()
        self.relay = nil
        self.key = nil
        if paired != nil { connection = .idle }

        let relay = try openRelay(relayUrl: mac.relayUrl, roomId: mac.roomId, invite: mac.invite)
        self.relay = relay

        let deviceId = keys.deviceId
        let agreeKey = try keys.agreePublicKey()
        let faceIdKey = try keys.faceIdPublicKey()
        let proof = Sealing.hmac(code: code, message: MobileProtocol.pairingTranscript(macId: mac.macId, deviceId: deviceId, agreeKey: agreeKey, faceIdKey: faceIdKey))
        let request = MobileWire(kind: "pair_request", deviceId: deviceId, deviceName: UIDevice.current.name, agreeKey: agreeKey, faceIdKey: faceIdKey, proof: proof)

        let reply: MobileWire
        do {
            reply = try await withCheckedThrowingContinuation { cont in
                pairingWaiter = cont
                do { try relay.send(request) } catch { self.failPairing(error) }
                Task {
                    try? await Task.sleep(for: .seconds(20))
                    self.failPairing(LinkError.pairing("Your Mac didn't answer. Check that Feynest is open, Phone access is on, and the code is still showing."))
                }
            }
        } catch {
            relay.stop()
            self.relay = nil
            throw error
        }

        guard reply.ok == true, let macAgreeKey = reply.macAgreeKey, let macProof = reply.proof else {
            relay.stop()
            self.relay = nil
            throw LinkError.pairing(Self.pairingWords(reply.reason))
        }
        let expected = Sealing.hmac(code: code, message: MobileProtocol.pairingReplyTranscript(macId: mac.macId, deviceId: deviceId, macAgreeKey: macAgreeKey))
        guard expected == macProof else {
            relay.stop()
            self.relay = nil
            throw LinkError.pairing("That reply didn't come from the Mac showing this code, so I didn't pair.")
        }
        let paired = PairedMac(macId: mac.macId, macName: mac.macName, macAgreeKey: macAgreeKey, roomId: mac.roomId, relayUrl: mac.relayUrl)
        if let data = try? JSONEncoder().encode(paired) { Keychain.set(data, for: "pairedMac") }
        UserDefaults.standard.set(0, forKey: "seq.\(mac.macId)")
        self.paired = paired
        try deriveKey()
        connection = .live
        greet()
    }

    private func failPairing(_ error: Error) {
        pairingWaiter?.resume(throwing: error)
        pairingWaiter = nil
    }

    private static func pairingWords(_ reason: String?) -> String {
        switch reason {
        case "expired": "That code has expired. Make a new one on your Mac."
        case "bad_code": "That code doesn't match the one on your Mac. Make a new one and scan again."
        case "too_many_tries": "Too many wrong codes. Make a new one on your Mac."
        default: "Your Mac couldn't pair with this phone."
        }
    }

    func unpair() async {
        relay?.stop()
        relay = nil
        key = nil
        Keychain.remove("pairedMac")
        paired = nil
        managers = []
        chats = [:]
        asks = []
        connection = .idle
    }

    // MARK: Connecting

    func connect() async {
        guard let paired else { return }
        if connection == .live || connection == .connecting { return }
        connection = .connecting
        do {
            try deriveKey()
            relay?.stop()
            relay = try openRelay(relayUrl: paired.relayUrl, roomId: paired.roomId, invite: nil)
            // Held until the room lets the phone in, then sent.
            greet()
        } catch {
            connection = .failed("Can't reach your Mac right now.")
        }
    }

    func disconnect() async {
        relay?.stop()
        relay = nil
        if paired != nil { connection = .idle }
    }

    private func deriveKey() throws {
        guard let paired else { throw LinkError.notPaired }
        let secret = try keys.sharedSecret(withMac: paired.macAgreeKey)
        key = Sealing.sharedKey(secret: secret, macId: paired.macId, deviceId: keys.deviceId)
    }

    private func greet() {
        send(.hello)
        send(.listManagers)
        send(.listAsks)
    }

    // MARK: Commands

    func refresh() async {
        if connection != .live { await connect() }
        send(.listManagers)
        send(.listAsks)
    }

    func open(_ manager: MobileManager) { send(.openChat(terminalId: manager.terminalId)) }

    func say(_ text: String, to terminalId: String, via: Via) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        var chat = chats[terminalId] ?? ChatState()
        chat.messages.append(ChatLine(id: UUID().uuidString, role: "user", text: text, at: Self.now()))
        chat.running = true
        chats[terminalId] = chat
        send(.send(terminalId: terminalId, text: text, via: via))
    }

    func stop(_ terminalId: String) { send(.interrupt(terminalId: terminalId)) }

    func deny(_ ask: ApprovalAsk, via: Via) {
        send(.answerApproval(terminalId: ask.terminalId, requestId: ask.requestId, decision: "deny", via: via))
    }

    /// Allow once with a tap. A risky one also asks for Face ID, and the Mac checks the signature.
    func allowByTap(_ ask: ApprovalAsk) async {
        if ask.risk != nil || !ask.allowVia.contains("tap") {
            guard let paired else { return }
            let seq = nextSeq()
            let challenge = MobileProtocol.approvalChallenge(macId: paired.macId, deviceId: keys.deviceId, terminalId: ask.terminalId, requestId: ask.requestId, seq: seq)
            do {
                let signature = try await keys.signWithFaceId(challenge, reason: "Allow once: \(ask.readBack)")
                send(.answerApproval(terminalId: ask.terminalId, requestId: ask.requestId, decision: "allow_once", via: .tap, faceIdSignature: signature), seq: seq)
            } catch {
                notice = "Face ID didn't go through, so nothing was allowed."
            }
            return
        }
        send(.answerApproval(terminalId: ask.terminalId, requestId: ask.requestId, decision: "allow_once", via: .tap))
    }

    /// Step one of a voice allow: the Mac hands back the exact words to read out and a one-time token.
    func prepareVoiceAllow(_ ask: ApprovalAsk) async throws -> (readBack: String, token: String) {
        let waiterKey = "\(ask.terminalId):\(ask.requestId)"
        return try await withCheckedThrowingContinuation { cont in
            voiceWaiters[waiterKey]?.resume(throwing: CancellationError())
            voiceWaiters[waiterKey] = cont
            send(.prepareVoiceApproval(terminalId: ask.terminalId, requestId: ask.requestId))
        }
    }

    /// Step two: what the speech recogniser heard goes to the Mac, which checks for "confirm" itself.
    func allowByVoice(_ ask: ApprovalAsk, token: String, transcript: String) {
        send(.answerApproval(terminalId: ask.terminalId, requestId: ask.requestId, decision: "allow_once", via: .voice, voiceToken: token, transcript: String(transcript.prefix(400))))
    }

    func answer(_ ask: QuestionAsk, answers: [String: [String]]?, via: Via) {
        send(.answerQuestion(terminalId: ask.terminalId, requestId: ask.requestId, answers: answers, via: via))
    }

    private func nextSeq() -> Int {
        guard let paired else { return 0 }
        let key = "seq.\(paired.macId)"
        let seq = UserDefaults.standard.integer(forKey: key) + 1
        UserDefaults.standard.set(seq, forKey: key)
        return seq
    }

    private func send(_ cmd: MobileCommand, seq: Int? = nil) {
        guard let relay, let key else {
            notice = "Your Mac isn't connected."
            return
        }
        let envelope = CommandEnvelope(seq: seq ?? nextSeq(), at: Self.now(), cmd: cmd)
        do {
            let box = try Sealing.seal(try JSONEncoder().encode(envelope), key: key)
            let wire = MobileWire.command(from: keys.deviceId, box: box)
            try relay.send(wire)
        } catch {
            notice = "Something went wrong sending that."
        }
    }

    // MARK: Events

    private func receive(_ wire: MobileWire) {
        switch wire.kind {
        case "pair_result" where wire.deviceId == keys.deviceId:
            pairingWaiter?.resume(returning: wire)
            pairingWaiter = nil
        case "evt" where wire.to == keys.deviceId:
            guard let key, let box = wire.box, let plain = Sealing.open(box, key: key),
                  let event = try? JSONDecoder().decode(MobileEvent.self, from: plain) else { return }
            handle(event)
        default: break
        }
    }

    private func handle(_ event: MobileEvent) {
        switch event {
        case .hello(let macName):
            if var paired, paired.macName != macName {
                paired.macName = macName
                self.paired = paired
                if let data = try? JSONEncoder().encode(paired) { Keychain.set(data, for: "pairedMac") }
            }
        case .managers(let list):
            managers = list
        case .chat(let id, let messages, let running, let asks):
            var chat = chats[id] ?? ChatState()
            chat.messages = messages
            chat.running = running
            chat.asks = asks
            if !running { chat.streaming = "" }
            chats[id] = chat
        case .delta(let id, let text):
            chats[id, default: ChatState()].streaming += text
            chats[id, default: ChatState()].running = true
        case .replyDone(let id, let text):
            var chat = chats[id] ?? ChatState()
            chat.messages.append(ChatLine(id: UUID().uuidString, role: "assistant", text: text, at: Self.now()))
            chat.streaming = ""
            chats[id] = chat
            replyFinished?(id, text)
        case .turnEnded(let id, let outcome, let error):
            chats[id, default: ChatState()].running = false
            chats[id, default: ChatState()].streaming = ""
            if outcome == "error" { notice = error.map { "The manager stopped: \($0)" } ?? "The manager stopped with an error." }
        case .ask(let ask):
            asks.removeAll { $0.id == ask.id }
            asks.append(ask)
            chats[ask.terminalId, default: ChatState()].asks.removeAll { $0.id == ask.id }
            chats[ask.terminalId, default: ChatState()].asks.append(ask)
            askArrived?(ask)
        case .askSettled(let id, let requestId):
            asks.removeAll { $0.terminalId == id && $0.requestId == requestId }
            chats[id]?.asks.removeAll { $0.requestId == requestId }
        case .asks(let list):
            asks = list
            for id in chats.keys { chats[id]?.asks = list.filter { $0.terminalId == id } }
        case .voiceApproval(let id, let requestId, let readBack, let token, _):
            voiceWaiters.removeValue(forKey: "\(id):\(requestId)")?.resume(returning: (readBack, token))
        case .result(_, let ok, let refusal, let detail):
            if !ok {
                notice = Refusal.words(refusal, detail: detail)
                // A refused prepare_voice_approval leaves its waiter hanging; let it go.
                for (k, waiter) in voiceWaiters { waiter.resume(throwing: LinkError.pairing(notice ?? "")); voiceWaiters[k] = nil }
            }
        case .unknown:
            break
        }
        // Keep the list's badges in step without waiting for the next refresh.
        for i in managers.indices { managers[i].openAsks = asks.filter { $0.terminalId == managers[i].terminalId }.count }
    }

    /// Voice mode hooks in here to speak a finished reply or a new ask.
    @ObservationIgnored var replyFinished: ((String, String) -> Void)?
    @ObservationIgnored var askArrived: ((MobileAsk) -> Void)?

    static func now() -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date())
    }
}
