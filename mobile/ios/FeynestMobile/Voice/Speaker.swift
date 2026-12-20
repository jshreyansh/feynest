import AVFoundation

/// Speaks with Apple's own voices. Free, and it works offline.
@MainActor
final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    private let synth = AVSpeechSynthesizer()
    private var done: CheckedContinuation<Void, Never>?

    override init() {
        super.init()
        synth.delegate = self
    }

    var isSpeaking: Bool { synth.isSpeaking }

    /// Speaks and returns when the words are out, or when stopped.
    func say(_ text: String) async {
        stop()
        try? AudioRoute.activate()
        let utterance = AVSpeechUtterance(string: Self.forSpeech(text))
        utterance.voice = Self.bestVoice()
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 1.05
        await withCheckedContinuation { cont in
            done = cont
            synth.speak(utterance)
        }
    }

    func stop() {
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        done?.resume()
        done = nil
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.done?.resume(); self.done = nil }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.done?.resume(); self.done = nil }
    }

    private static func bestVoice() -> AVSpeechSynthesisVoice? {
        let language = AVSpeechSynthesisVoice.currentLanguageCode()
        let voices = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == language }
        return voices.first { $0.quality == .premium } ?? voices.first { $0.quality == .enhanced } ?? AVSpeechSynthesisVoice(language: language)
    }

    /// Replies are written for reading: drop code blocks and markdown marks before speaking.
    static func forSpeech(_ text: String) -> String {
        var out = text.replacingOccurrences(of: "```[\\s\\S]*?```", with: " I've put the code on screen. ", options: .regularExpression)
        out = out.replacingOccurrences(of: "`([^`]*)`", with: "$1", options: .regularExpression)
        out = out.replacingOccurrences(of: "\\[([^\\]]+)\\]\\([^)]+\\)", with: "$1", options: .regularExpression)
        out = out.replacingOccurrences(of: "[*_#>]+", with: "", options: .regularExpression)
        if out.count > 900 { out = String(out.prefix(900)) + ". The rest is on screen." }
        return out
    }
}
