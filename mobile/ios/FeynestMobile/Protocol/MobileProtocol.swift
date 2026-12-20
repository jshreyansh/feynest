import Foundation

// The Swift side of shared/mobile-protocol.ts. Keep the two in step:
// field names and "type"/"kind" values are the wire format.

enum MobileProtocol {
    static let version = 1
    static let confirmWord = "confirm"
    static func pairingTranscript(macId: String, deviceId: String, agreeKey: String, faceIdKey: String) -> String {
        ["feynest-pair-v1", macId, deviceId, agreeKey, faceIdKey].joined(separator: "\n")
    }

    static func pairingReplyTranscript(macId: String, deviceId: String, macAgreeKey: String) -> String {
        ["feynest-pair-reply-v1", macId, deviceId, macAgreeKey].joined(separator: "\n")
    }

    static func approvalChallenge(macId: String, deviceId: String, terminalId: String, requestId: String, seq: Int) -> String {
        ["feynest-allow-once-v1", macId, deviceId, terminalId, requestId, String(seq)].joined(separator: "\n")
    }
}

// MARK: - What the phone sees

struct MobileManager: Codable, Identifiable, Hashable {
    var terminalId: String
    var workdeskId: String
    var workdeskName: String
    var name: String
    var agent: String
    var chat: Bool
    var running: Bool
    var busy: Bool
    var openAsks: Int
    var lastReply: String?
    var lastAt: String?
    var id: String { terminalId }
}

enum RiskKind: String, Codable {
    case delete, push_main, deploy, payment, message, secret

    var label: String {
        switch self {
        case .delete: "Deletes files or data"
        case .push_main: "Pushes to main or merges"
        case .deploy: "Deploys or publishes"
        case .payment: "Moves money"
        case .message: "Messages other people"
        case .secret: "Reads or writes a secret"
        }
    }
}

struct ApprovalAsk: Codable, Hashable {
    var terminalId: String
    var requestId: String
    var at: String
    var toolName: String
    var readBack: String
    var detail: String
    var risk: RiskKind?
    var allowVia: [String]
}

struct QuestionItem: Codable, Hashable, Identifiable {
    struct Option: Codable, Hashable { var label: String; var description: String?; var recommended: Bool? }
    var id: String
    var header: String
    var question: String
    var options: [Option]?
    var multiSelect: Bool
    var allowOther: Bool
}

struct QuestionAsk: Codable, Hashable {
    var terminalId: String
    var requestId: String
    var at: String
    var questions: [QuestionItem]
    var secret: Bool
}

enum MobileAsk: Codable, Hashable, Identifiable {
    case approval(ApprovalAsk)
    case question(QuestionAsk)

    var terminalId: String { switch self { case .approval(let a): a.terminalId; case .question(let q): q.terminalId } }
    var requestId: String { switch self { case .approval(let a): a.requestId; case .question(let q): q.requestId } }
    var id: String { "\(terminalId):\(requestId)" }

    private enum K: String, CodingKey { case kind }
    init(from decoder: Decoder) throws {
        let kind = try decoder.container(keyedBy: K.self).decode(String.self, forKey: .kind)
        self = kind == "approval" ? .approval(try ApprovalAsk(from: decoder)) : .question(try QuestionAsk(from: decoder))
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        switch self {
        case .approval(let a): try c.encode("approval", forKey: .kind); try a.encode(to: encoder)
        case .question(let q): try c.encode("question", forKey: .kind); try q.encode(to: encoder)
        }
    }
}

struct ChatLine: Codable, Hashable, Identifiable {
    var id: String
    var role: String // "user" | "assistant"
    var text: String
    var at: String?
}

// MARK: - Commands (phone → Mac)

enum Via: String, Codable { case typed, tap, voice }

enum MobileCommand: Encodable {
    case hello
    case listManagers
    case openChat(terminalId: String)
    case listAsks
    case send(terminalId: String, text: String, via: Via)
    case interrupt(terminalId: String)
    case prepareVoiceApproval(terminalId: String, requestId: String)
    case answerApproval(terminalId: String, requestId: String, decision: String, via: Via, voiceToken: String? = nil, transcript: String? = nil, faceIdSignature: String? = nil)
    case answerQuestion(terminalId: String, requestId: String, answers: [String: [String]]?, via: Via)

    private enum K: String, CodingKey { case type, terminalId, text, via, requestId, decision, voiceToken, transcript, faceIdSignature, answers }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        switch self {
        case .hello: try c.encode("hello", forKey: .type)
        case .listManagers: try c.encode("list_managers", forKey: .type)
        case .listAsks: try c.encode("list_asks", forKey: .type)
        case .openChat(let t): try c.encode("open_chat", forKey: .type); try c.encode(t, forKey: .terminalId)
        case .interrupt(let t): try c.encode("interrupt", forKey: .type); try c.encode(t, forKey: .terminalId)
        case .send(let t, let text, let via):
            try c.encode("send", forKey: .type); try c.encode(t, forKey: .terminalId); try c.encode(text, forKey: .text); try c.encode(via, forKey: .via)
        case .prepareVoiceApproval(let t, let r):
            try c.encode("prepare_voice_approval", forKey: .type); try c.encode(t, forKey: .terminalId); try c.encode(r, forKey: .requestId)
        case .answerApproval(let t, let r, let decision, let via, let token, let transcript, let sig):
            try c.encode("answer_approval", forKey: .type); try c.encode(t, forKey: .terminalId); try c.encode(r, forKey: .requestId)
            try c.encode(decision, forKey: .decision); try c.encode(via, forKey: .via)
            try c.encodeIfPresent(token, forKey: .voiceToken); try c.encodeIfPresent(transcript, forKey: .transcript); try c.encodeIfPresent(sig, forKey: .faceIdSignature)
        case .answerQuestion(let t, let r, let answers, let via):
            try c.encode("answer_question", forKey: .type); try c.encode(t, forKey: .terminalId); try c.encode(r, forKey: .requestId)
            if let answers { try c.encode(answers, forKey: .answers) } else { try c.encodeNil(forKey: .answers) }
            try c.encode(via, forKey: .via)
        }
    }
}

struct CommandEnvelope: Encodable {
    var v = MobileProtocol.version
    var seq: Int
    var at: String
    var cmd: MobileCommand
}

// MARK: - Events (Mac → phone)

enum MobileEvent: Decodable {
    case hello(macName: String)
    case managers([MobileManager])
    case chat(terminalId: String, messages: [ChatLine], running: Bool, asks: [MobileAsk])
    case delta(terminalId: String, text: String)
    case replyDone(terminalId: String, text: String)
    case turnEnded(terminalId: String, outcome: String, error: String?)
    case ask(MobileAsk)
    case askSettled(terminalId: String, requestId: String)
    case asks([MobileAsk])
    case voiceApproval(terminalId: String, requestId: String, readBack: String, voiceToken: String, expiresAt: String)
    case result(seq: Int, ok: Bool, refusal: String?, detail: String?)
    case unknown

    private enum K: String, CodingKey { case type, macName, managers, terminalId, messages, running, asks, text, outcome, error, ask, requestId, readBack, voiceToken, expiresAt, seq, ok, refusal, detail }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        switch try c.decode(String.self, forKey: .type) {
        case "hello": self = .hello(macName: try c.decode(String.self, forKey: .macName))
        case "managers": self = .managers(try c.decode([MobileManager].self, forKey: .managers))
        case "chat":
            self = .chat(terminalId: try c.decode(String.self, forKey: .terminalId), messages: try c.decode([ChatLine].self, forKey: .messages),
                         running: try c.decode(Bool.self, forKey: .running), asks: try c.decode([MobileAsk].self, forKey: .asks))
        case "delta": self = .delta(terminalId: try c.decode(String.self, forKey: .terminalId), text: try c.decode(String.self, forKey: .text))
        case "reply_done": self = .replyDone(terminalId: try c.decode(String.self, forKey: .terminalId), text: try c.decode(String.self, forKey: .text))
        case "turn_ended":
            self = .turnEnded(terminalId: try c.decode(String.self, forKey: .terminalId), outcome: try c.decode(String.self, forKey: .outcome), error: try c.decodeIfPresent(String.self, forKey: .error))
        case "ask": self = .ask(try c.decode(MobileAsk.self, forKey: .ask))
        case "ask_settled": self = .askSettled(terminalId: try c.decode(String.self, forKey: .terminalId), requestId: try c.decode(String.self, forKey: .requestId))
        case "asks": self = .asks(try c.decode([MobileAsk].self, forKey: .asks))
        case "voice_approval":
            self = .voiceApproval(terminalId: try c.decode(String.self, forKey: .terminalId), requestId: try c.decode(String.self, forKey: .requestId),
                                  readBack: try c.decode(String.self, forKey: .readBack), voiceToken: try c.decode(String.self, forKey: .voiceToken),
                                  expiresAt: try c.decode(String.self, forKey: .expiresAt))
        case "result":
            self = .result(seq: try c.decode(Int.self, forKey: .seq), ok: try c.decode(Bool.self, forKey: .ok),
                           refusal: try c.decodeIfPresent(String.self, forKey: .refusal), detail: try c.decodeIfPresent(String.self, forKey: .detail))
        default: self = .unknown
        }
    }
}

// MARK: - Wire

struct SealedBox: Codable { var iv: String; var ct: String }

/// What travels on the relay. Pairing is in the clear (HMAC'd with the code); everything else is sealed.
struct MobileWire: Codable {
    var kind: String
    var from: String?
    var to: String?
    var box: SealedBox?
    var deviceId: String?
    var deviceName: String?
    var agreeKey: String?
    var faceIdKey: String?
    var proof: String?
    var ok: Bool?
    var macAgreeKey: String?
    var reason: String?
}

extension MobileWire {
    static func command(from deviceId: String, box: SealedBox) -> MobileWire { MobileWire(kind: "cmd", from: deviceId, box: box) }
}

enum Refusal {
    /// What a refusal from the Mac means, in words for the person.
    static func words(_ code: String?, detail: String? = nil) -> String {
        switch code {
        case "always_allow_not_from_phone": "Always-allow is set on your Mac only."
        case "secret_answer_on_mac": "This one asks for a secret, so answer it on your Mac."
        case "risky_needs_face_id": "This needs a tap and Face ID\(detail.flatMap { RiskKind(rawValue: $0)?.label.lowercased() }.map { ": \($0)" } ?? "")."
        case "face_id_signature_bad": "Face ID didn't check out. Nothing was allowed."
        case "voice_confirm_word_missing": "I didn't hear \"confirm\", so nothing was allowed."
        case "voice_token_missing", "voice_token_stale": "That took too long. Ask me to read it again."
        case "ask_gone": "It was already answered."
        case "not_running": "That manager isn't running on your Mac."
        case "not_a_chat": "That manager runs in a terminal, so it can be read on the Mac only."
        case "unknown_manager": "That manager isn't on your Mac any more."
        case "too_long": "That message is too long."
        default: "Your Mac couldn't do that."
        }
    }
}

/// What the pairing QR code on the Mac holds: a feynest://pair link with the
/// Mac's id and name, the pairing code, the Mac's room on the relay, a
/// one-time invite into that room, and the relay's address.
struct PairInvite: Hashable, Identifiable {
    var macId: String
    var macName: String
    var code: String
    var roomId: String
    var invite: String
    var relayUrl: String
    var id: String { macId + code }

    init(macId: String, macName: String, code: String, roomId: String, invite: String, relayUrl: String) {
        self.macId = macId
        self.macName = macName
        self.code = code
        self.roomId = roomId
        self.invite = invite
        self.relayUrl = relayUrl
    }

    init?(url: URL) {
        let place = url.host ?? url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard url.scheme == "feynest", place == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func get(_ name: String) -> String { items.first { $0.name == name }?.value ?? "" }
        // The Mac writes the query the web way, where "+" is a space.
        let name = get("n").replacingOccurrences(of: "+", with: " ")
        let invite = PairInvite(macId: get("m"), macName: name.isEmpty ? "Mac" : name, code: get("c"),
                                roomId: get("r"), invite: get("t"), relayUrl: get("u"))
        let urlSafe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
        guard !invite.macId.isEmpty, !invite.code.isEmpty,
              invite.roomId.count == 43, invite.roomId.unicodeScalars.allSatisfy(urlSafe.contains),
              (16...128).contains(invite.invite.count),
              invite.relayUrl.hasPrefix("https://"), URL(string: invite.relayUrl)?.host != nil else { return nil }
        self = invite
    }

    init?(text: String) {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        self.init(url: url)
    }
}
