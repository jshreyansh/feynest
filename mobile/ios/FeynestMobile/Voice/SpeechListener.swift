import AVFoundation
import Speech

/// Turns speech into text with Apple's own recogniser: free, and on the device where it can be.
/// What it hears is what goes to the Mac for a voice allow, never anything a model wrote.
@MainActor
final class SpeechListener {
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var silence: Task<Void, Never>?
    private let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))

    private(set) var isListening = false
    private var latest = ""
    var onPartial: ((String) -> Void)?
    /// Called once, with the final words, when the person stops or goes quiet.
    var onFinal: ((String) -> Void)?
    /// How the level moves, 0...1, for the waveform.
    var onLevel: ((Float) -> Void)?

    static func askPermission() async -> Bool {
        let speech = await withCheckedContinuation { cont in
            SFSpeechRecognizer.requestAuthorization { cont.resume(returning: $0 == .authorized) }
        }
        let mic = await AVAudioApplication.requestRecordPermission()
        return speech && mic
    }

    func start(quietAfter: Duration = .seconds(1.6)) throws {
        stop(deliver: false)
        guard let recognizer, recognizer.isAvailable else { throw VoiceError.noRecognizer }
        try AudioRoute.activate()

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        request.addsPunctuation = true
        self.request = request

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            request.append(buffer)
            let level = Self.level(of: buffer)
            Task { @MainActor in self?.onLevel?(level) }
        }
        engine.prepare()
        try engine.start()
        isListening = true

        latest = ""
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in
                guard let self else { return }
                if let result {
                    self.latest = result.bestTranscription.formattedString
                    self.onPartial?(self.latest)
                    self.armSilence(after: quietAfter)
                    if result.isFinal { self.finish(self.latest) }
                } else if error != nil, self.isListening {
                    self.finish(self.latest)
                }
            }
        }
        armSilence(after: .seconds(6)) // nothing said at all
    }

    /// The person tapped to send.
    func stop(deliver: Bool = true) {
        guard isListening else { return }
        if deliver { request?.endAudio() } else { finish(nil) }
    }

    private func armSilence(after: Duration) {
        silence?.cancel()
        silence = Task { [weak self] in
            try? await Task.sleep(for: after)
            guard !Task.isCancelled else { return }
            self?.request?.endAudio()
        }
    }

    private func finish(_ text: String?) {
        guard isListening else { return }
        isListening = false
        silence?.cancel()
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        task?.cancel()
        task = nil
        request = nil
        onLevel?(0)
        if let text { onFinal?(text) }
    }

    nonisolated private static func level(of buffer: AVAudioPCMBuffer) -> Float {
        guard let data = buffer.floatChannelData?[0] else { return 0 }
        let count = Int(buffer.frameLength)
        guard count > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<count { sum += data[i] * data[i] }
        let rms = sqrt(sum / Float(count))
        return min(1, rms * 12)
    }
}

enum VoiceError: LocalizedError {
    case noRecognizer, noPermission

    var errorDescription: String? {
        switch self {
        case .noRecognizer: "Speech recognition isn't available right now."
        case .noPermission: "Feynest needs the microphone and speech recognition. You can turn them on in Settings."
        }
    }
}

/// One audio setup for listening and speaking, that also uses Bluetooth
/// headsets, so the Ray-Ban Meta glasses work as mic and speaker.
enum AudioRoute {
    static func activate() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP, .duckOthers])
        try session.setActive(true, options: [])
    }

    static func release() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
