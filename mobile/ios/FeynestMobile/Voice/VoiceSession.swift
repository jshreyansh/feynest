import Foundation
import Observation

/// Voice mode inside a chat, the way ChatGPT does it: you talk, the manager's
/// reply is read out, and it listens again. A permission is read back word for
/// word and allowed only if you say "confirm"; anything risky waits for Face ID.
@MainActor
@Observable
final class VoiceSession {
    enum Phase: Equatable { case off, listening, thinking, speaking, confirming, waitingForTap }

    private(set) var phase: Phase = .off
    private(set) var heard = ""
    private(set) var level: Float = 0
    private(set) var terminalId: String?
    var problem: String?

    @ObservationIgnored private let listener = SpeechListener()
    @ObservationIgnored private let speaker = Speaker()
    @ObservationIgnored private weak var link: MacLink?
    @ObservationIgnored private var managerName = "Your manager"
    @ObservationIgnored private var once: CheckedContinuation<String, Never>?

    var isOn: Bool { phase != .off }

    init() {
        listener.onPartial = { [weak self] in self?.heard = $0 }
        listener.onLevel = { [weak self] in self?.level = $0 }
        listener.onFinal = { [weak self] text in self?.heardAll(text) }
    }

    func begin(with manager: MobileManager, link: MacLink) async {
        guard await SpeechListener.askPermission() else {
            problem = VoiceError.noPermission.localizedDescription
            return
        }
        self.link = link
        terminalId = manager.terminalId
        managerName = manager.name
        link.replyFinished = { [weak self] id, text in
            guard let self, id == self.terminalId, self.isOn else { return }
            Task { await self.speakReply(text) }
        }
        link.askArrived = { [weak self] ask in
            guard let self, ask.terminalId == self.terminalId, self.isOn else { return }
            Task { await self.handle(ask) }
        }
        // An ask that was already waiting is the first thing to hear about.
        if let waiting = link.chats[manager.terminalId]?.asks.first {
            phase = .thinking
            await handle(waiting)
        } else {
            listen()
        }
    }

    func end() {
        phase = .off
        heard = ""
        listener.stop(deliver: false)
        speaker.stop()
        once?.resume(returning: "")
        once = nil
        link?.replyFinished = nil
        link?.askArrived = nil
        terminalId = nil
        AudioRoute.release()
    }

    /// The big button: send what you said, cut a reply short, or start listening.
    func tap() {
        switch phase {
        case .listening, .confirming: listener.stop(deliver: true)
        case .speaking: speaker.stop()
        case .thinking, .waitingForTap, .off: listen()
        }
    }

    private func listen() {
        do {
            heard = ""
            try listener.start()
            phase = .listening
        } catch {
            problem = error.localizedDescription
            phase = .waitingForTap
        }
    }

    private func heardAll(_ text: String) {
        if let once {
            self.once = nil
            once.resume(returning: text)
            return
        }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard phase == .listening, let terminalId, let link else { return }
        if text.isEmpty { phase = .waitingForTap; return }
        link.say(text, to: terminalId, via: .voice)
        phase = .thinking
    }

    private func listenOnce() async -> String {
        await withCheckedContinuation { cont in
            once = cont
            do { heard = ""; try listener.start(quietAfter: .seconds(1.2)) } catch { once = nil; cont.resume(returning: "") }
        }
    }

    private func speakReply(_ text: String) async {
        phase = .speaking
        await speaker.say(text)
        if phase == .speaking { listen() }
    }

    // MARK: Asks by voice

    private func handle(_ ask: MobileAsk) async {
        listener.stop(deliver: false)
        speaker.stop()
        switch ask {
        case .approval(let approval): await handle(approval)
        case .question(let question): await handle(question)
        }
    }

    private func handle(_ ask: ApprovalAsk) async {
        guard let link else { return }
        guard ask.allowVia.contains("voice") else {
            phase = .speaking
            let why = ask.risk.map { " It \($0.label.lowercased())." } ?? ""
            await speaker.say("\(managerName) wants to \(Self.lowerFirst(ask.readBack)).\(why) That needs a tap and Face ID on screen.")
            phase = .waitingForTap
            return
        }
        do {
            // The words come from the Mac, so what you hear is exactly what you allow.
            let (readBack, token) = try await link.prepareVoiceAllow(ask)
            phase = .confirming
            await speaker.say("\(managerName) wants to \(Self.lowerFirst(readBack)). Say confirm to allow it once, or say no.")
            guard phase == .confirming else { return }
            phase = .confirming
            let said = await listenOnce()
            let words = Self.words(said)
            if words.contains(where: { Self.noWords.contains($0) }) || words.isEmpty {
                link.deny(ask, via: .voice)
                await speaker.say(words.isEmpty ? "I didn't hear anything, so I said no." : "Okay, I said no.")
            } else if words.contains(MobileProtocol.confirmWord) {
                link.allowByVoice(ask, token: token, transcript: said)
                await speaker.say("Allowed once.")
            } else {
                await speaker.say("I didn't hear confirm, so nothing's allowed. You can tap Allow on screen.")
                phase = .waitingForTap
                return
            }
            if isOn { phase = .thinking }
        } catch {
            phase = .waitingForTap
        }
    }

    private func handle(_ ask: QuestionAsk) async {
        guard let link else { return }
        guard !ask.secret, ask.questions.count == 1, let q = ask.questions.first, let options = q.options, !options.isEmpty, !q.multiSelect else {
            phase = .speaking
            await speaker.say(ask.secret ? "\(managerName) asks for something secret. Please answer that on your Mac." : "\(managerName) has a question for you on screen.")
            phase = .waitingForTap
            return
        }
        phase = .confirming
        let list = options.enumerated().map { "\($0.offset + 1), \($0.element.label)" }.joined(separator: ". ")
        await speaker.say("\(q.question) \(list).")
        guard phase == .confirming else { return }
        let said = await listenOnce()
        if let pick = Self.pick(said, from: options.map(\.label)) {
            link.answer(ask, answers: [q.id: [pick]], via: .voice)
            await speaker.say("Okay, \(pick).")
            if isOn { phase = .thinking }
        } else if q.allowOther, !said.trimmingCharacters(in: .whitespaces).isEmpty {
            link.answer(ask, answers: [q.id: [said]], via: .voice)
            if isOn { phase = .thinking }
        } else {
            await speaker.say("I didn't catch which one. You can pick it on screen.")
            phase = .waitingForTap
        }
    }

    // MARK: Words

    nonisolated static let noWords: Set<String> = ["no", "nope", "deny", "don't", "dont", "stop", "cancel", "never", "not"]

    nonisolated static func words(_ text: String) -> [String] {
        text.lowercased().components(separatedBy: CharacterSet.letters.inverted.subtracting(CharacterSet(charactersIn: "'"))).filter { !$0.isEmpty }
    }

    /// Matches "the second one", "two" or the option's own words.
    nonisolated static func pick(_ said: String, from labels: [String]) -> String? {
        let words = Self.words(said)
        // "second" before "one", so "the second one" means the second option.
        let ordinals = ["first", "second", "third", "fourth", "fifth"]
        let numbers = [["one", "1"], ["two", "2"], ["three", "3"], ["four", "4"], ["five", "5"]]
        for (i, name) in ordinals.enumerated() where i < labels.count && words.contains(name) { return labels[i] }
        for (i, names) in numbers.enumerated() where i < labels.count && words.contains(where: { names.contains($0) }) { return labels[i] }
        let heard = said.lowercased()
        return labels.first { heard.contains($0.lowercased()) }
    }

    nonisolated static func lowerFirst(_ s: String) -> String { s.prefix(1).lowercased() + s.dropFirst() }
}
