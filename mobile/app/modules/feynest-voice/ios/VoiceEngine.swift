import AVFoundation
import Foundation

/// What the engine tells JavaScript.
enum VoiceEvent: Sendable {
  case chunk(pcm: String, level: Double)
  case output(level: Double, playing: Bool)
  case route(name: String, kind: String)
  case interrupted(Bool)
  case failed(String)
}

struct VoiceEngineError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

/// The tap's buffer, handed once from the audio thread to the engine's queue.
private struct TapBuffer: @unchecked Sendable {
  let buffer: AVAudioPCMBuffer
}

/// Gives a converter one buffer, then says there's no more for now.
private final class OneBuffer: @unchecked Sendable {
  private var buffer: AVAudioPCMBuffer?
  init(_ buffer: AVAudioPCMBuffer) { self.buffer = buffer }
  func take() -> AVAudioPCMBuffer? {
    defer { buffer = nil }
    return buffer
  }
}

/// Microphone and speaker for a live call: one AVAudioEngine, so Apple's voice
/// processing hears exactly what is played and takes it out of the mic.
///
/// Every stored property is touched only on `queue`; that is what makes this
/// `@unchecked Sendable` true. Work is queued in the order JavaScript asked,
/// so a stop can't be overtaken by the start before it.
final class VoiceEngine: @unchecked Sendable {
  private static let rate: Double = 24_000
  /// 20 ms and 40 ms: the least and the most sent in one chunk.
  private static let minChunk = 480
  private static let maxChunk = 960
  private static let meterEvery = 0.05
  private static let maxRetries = 6

  private let queue = DispatchQueue(label: "si.feynest.voice", qos: .userInitiated)
  private let emit: @Sendable (VoiceEvent) -> Void

  private let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: VoiceEngine.rate, channels: 1, interleaved: false)!
  private let wireFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: VoiceEngine.rate, channels: 1, interleaved: true)!

  /// A call wants sound, even while an interruption or a rebuild has it silent.
  private var wanted = false
  private var interrupted = false
  private var startError: VoiceEngineError?

  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var converter: AVAudioConverter?
  /// Changes with every engine, so a late buffer or notification from the last one is ignored.
  private var generation = 0
  private var retries = 0

  private var muted = false
  /// nil until the person picks: headset if there is one, else the speaker.
  private var speaker: Bool?
  private var pending: [Int16] = []

  private var timeline = PlaybackTimeline()
  /// The player's clock when it last answered: an engine that stopped by itself no longer does.
  private var lastClock: Int64 = 0
  private var meter: DispatchSourceTimer?
  private var observers: [any NSObjectProtocol] = []

  init(emit: @escaping @Sendable (VoiceEvent) -> Void) {
    self.emit = emit
    observe()
  }

  // MARK: - From JavaScript

  /// Starts, or starts again after `pause`. `settled` says how it went.
  func start() {
    queue.async { [self] in
      guard !wanted else { return }
      wanted = true
      interrupted = false
      startError = nil
      retries = 0
      do {
        try bringUp()
      } catch {
        wanted = false
        tearDown()
        releaseSession()
        startError = VoiceEngineError(message: "The microphone didn't start: \(error.localizedDescription)")
      }
    }
  }

  /// Lets go of the mic and speaker but keeps the audio session, for the phone's own voice and recogniser.
  func pause() {
    queue.async { [self] in
      wanted = false
      tearDown()
      timeline.clear()
      lastClock = 0
    }
  }

  func stop() {
    queue.async { [self] in
      let had = wanted || engine != nil
      wanted = false
      tearDown()
      timeline.clear()
      lastClock = 0
      muted = false
      speaker = nil
      if had { releaseSession() }
    }
  }

  /// Returns once everything asked so far has happened. Throws if the last start failed.
  func settled() async throws {
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
      queue.async { [self] in
        if let startError {
          done.resume(throwing: startError)
        } else {
          done.resume()
        }
      }
    }
  }

  func setMuted(_ on: Bool) {
    queue.async { [self] in
      muted = on
      pending.removeAll(keepingCapacity: true)
    }
  }

  func beginReply() {
    queue.async { [self] in timeline.beginReply() }
  }

  func play(base64: String) {
    queue.async { [self] in
      guard wanted, !interrupted, let data = Data(base64Encoded: base64) else { return }
      let samples: [Float] = data.withUnsafeBytes { raw in
        (0..<(raw.count / 2)).map { i in
          Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32_768
        }
      }
      guard !samples.isEmpty else { return }
      timeline.append(samples, clock: clock())
      // Between engines it waits in the timeline; the next engine queues it.
      if let player { schedule(samples, on: player) }
      startMeter()
    }
  }

  /// Silence, now. Returns how many ms of the current reply were heard.
  func flush() -> Double {
    queue.sync {
      let frames = timeline.heard(at: audibleClock())
      timeline.clear()
      lastClock = 0
      if let player {
        player.stop()
        player.reset()
        if engine?.isRunning == true { player.play() }
      }
      stopMeter()
      return Double(frames) / VoiceEngine.rate * 1000
    }
  }

  func setSpeaker(_ on: Bool) {
    queue.async { [self] in
      speaker = on
      guard wanted else { return }
      do {
        try configureSession()
      } catch {
        emit(.failed("Couldn't change where the sound goes."))
      }
      emitRoute()
    }
  }

  static func route() -> (name: String, kind: String) {
    guard let port = AVAudioSession.sharedInstance().currentRoute.outputs.first else { return ("Speaker", "speaker") }
    switch port.portType {
    case .builtInSpeaker: return ("Speaker", "speaker")
    case .builtInReceiver: return ("iPhone", "earpiece")
    case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE: return (port.portName, "bluetooth")
    default: return (port.portName, "wired")
    }
  }

  // MARK: - Session

  private func configureSession() throws {
    let session = AVAudioSession.sharedInstance()
    #if compiler(>=6.2)
      var options: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP]
    #else
      var options: AVAudioSession.CategoryOptions = [.allowBluetooth, .allowBluetoothA2DP]
    #endif
    // With it on, "not the speaker" would still be the speaker when there's no headset.
    if speaker != false { options.insert(.defaultToSpeaker) }
    try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
    // A wish, not a need: Bluetooth picks its own.
    try? session.setPreferredIOBufferDuration(0.02)
    try session.setActive(true)
    // Glasses and earbuds have their own mic; use it with their speaker.
    if speaker != true, let headset = session.availableInputs?.first(where: { $0.portType == .bluetoothHFP }) {
      try? session.setPreferredInput(headset)
    } else {
      try? session.setPreferredInput(nil)
    }
    try session.overrideOutputAudioPort(speaker == true ? .speaker : .none)
  }

  private func releaseSession() {
    // Fails when something else in the app is still playing; then it isn't ours to end.
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  // MARK: - Engine

  private func bringUp() throws {
    let unheard = timeline.rebase(at: clock())
    lastClock = 0
    tearDown()
    try configureSession()

    generation += 1
    let id = generation
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    // The player is in the graph before voice processing goes on: what it plays is the echo reference.
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: playFormat)
    let input = engine.inputNode
    try input.setVoiceProcessingEnabled(true)
    if #available(iOS 17.0, *) {
      input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
    }
    // Voice processing can change the hardware's format; join the mixer to what it is now.
    let out = engine.outputNode.inputFormat(forBus: 0)
    let mic = input.outputFormat(forBus: 0)
    guard out.sampleRate > 0, out.channelCount > 0, mic.sampleRate > 0, mic.channelCount > 0 else {
      throw VoiceEngineError(message: "no audio route is ready")
    }
    engine.connect(engine.mainMixerNode, to: engine.outputNode, format: out)

    // No format: whatever the hardware gives is taken, and the converter follows it.
    input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(mic.sampleRate * 0.02), format: nil) { [weak self] buffer, _ in
      guard let self else { return }
      let tapped = TapBuffer(buffer: buffer)
      self.queue.async { self.heard(tapped.buffer, from: id) }
    }
    self.engine = engine
    self.player = player
    engine.prepare()
    try engine.start()
    player.play()
    for samples in unheard { schedule(samples, on: player) }
    if !unheard.isEmpty { startMeter() }
    retries = 0
    emitRoute()
  }

  private func tearDown() {
    generation += 1
    stopMeter()
    pending.removeAll(keepingCapacity: true)
    converter = nil
    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      player?.stop()
      engine.stop()
    }
    player = nil
    engine = nil
  }

  /// The hardware changed under the call (glasses on, earbuds out): a new engine in its format.
  private func rebuild() {
    guard wanted, !interrupted else { return }
    do {
      try bringUp()
    } catch {
      tearDown()
      retries += 1
      guard retries <= VoiceEngine.maxRetries else {
        wanted = false
        releaseSession()
        emit(.failed("The microphone stopped."))
        return
      }
      // Bluetooth takes a moment to say what it is.
      let id = generation
      queue.asyncAfter(deadline: .now() + 0.35) { [weak self] in
        guard let self, self.generation == id else { return }
        self.rebuild()
      }
    }
  }

  // MARK: - Microphone

  private func heard(_ buffer: AVAudioPCMBuffer, from id: Int) {
    guard id == generation, !muted, buffer.frameLength > 0 else { return }
    if converter?.inputFormat != buffer.format {
      converter = AVAudioConverter(from: buffer.format, to: wireFormat)
      // Voice processing puts the cleaned voice in the first channel.
      if buffer.format.channelCount > 1 { converter?.channelMap = [0] }
    }
    guard let converter else { return }
    let room = AVAudioFrameCount(Double(buffer.frameLength) * VoiceEngine.rate / buffer.format.sampleRate) + 64
    guard let out = AVAudioPCMBuffer(pcmFormat: wireFormat, frameCapacity: room) else { return }
    let once = OneBuffer(buffer)
    var problem: NSError?
    let status = converter.convert(to: out, error: &problem) { _, state in
      let next = once.take()
      state.pointee = next == nil ? .noDataNow : .haveData
      return next
    }
    guard status != .error, let samples = out.int16ChannelData?[0] else { return }
    pending.append(contentsOf: UnsafeBufferPointer(start: samples, count: Int(out.frameLength)))

    var from = 0
    while pending.count - from >= VoiceEngine.minChunk {
      let chunk = pending[from..<min(from + VoiceEngine.maxChunk, pending.count)]
      from += chunk.count
      let pcm = chunk.withUnsafeBytes { Data($0) }.base64EncodedString()
      emit(.chunk(pcm: pcm, level: VoiceEngine.level(chunk.lazy.map { Float($0) / 32_768 })))
    }
    pending.removeFirst(from)
  }

  /// RMS as an ear would rank it: -50 dB is nothing, -10 dB is loud.
  private static func level(_ samples: some Collection<Float>) -> Double {
    guard !samples.isEmpty else { return 0 }
    let rms = (samples.reduce(Float(0)) { $0 + $1 * $1 } / Float(samples.count)).squareRoot()
    guard rms > 0 else { return 0 }
    return min(max((20 * log10(Double(rms)) + 50) / 40, 0), 1)
  }

  // MARK: - Speaker

  private func schedule(_ samples: [Float], on player: AVAudioPlayerNode) {
    guard let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(samples.count)),
      let channel = buffer.floatChannelData?[0]
    else { return }
    channel.update(from: samples, count: samples.count)
    buffer.frameLength = AVAudioFrameCount(samples.count)
    player.scheduleBuffer(buffer, completionHandler: nil)
  }

  /// The player's own time, in 24 kHz frames since it started.
  private func clock() -> Int64 {
    guard let player, engine?.isRunning == true, let node = player.lastRenderTime, node.isSampleTimeValid,
      let time = player.playerTime(forNodeTime: node), time.sampleRate > 0
    else { return lastClock }
    lastClock = max(0, Int64(Double(time.sampleTime) * VoiceEngine.rate / time.sampleRate))
    return lastClock
  }

  /// What is reaching the ear now: over Bluetooth that's well behind the player.
  private func audibleClock() -> Int64 {
    max(0, clock() - Int64(AVAudioSession.sharedInstance().outputLatency * VoiceEngine.rate))
  }

  private func startMeter() {
    guard meter == nil, player != nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: VoiceEngine.meterEvery)
    timer.setEventHandler { [weak self] in self?.measure() }
    meter = timer
    timer.resume()
  }

  private func measure() {
    let now = audibleClock()
    timeline.prune(at: now)
    if timeline.isIdle(at: now) { return stopMeter() }
    emit(.output(level: VoiceEngine.level(timeline.window(at: now, frames: Int(VoiceEngine.rate * VoiceEngine.meterEvery))), playing: true))
  }

  private func stopMeter() {
    guard let timer = meter else { return }
    timer.cancel()
    meter = nil
    emit(.output(level: 0, playing: false))
  }

  // MARK: - What iOS does meanwhile

  private func observe() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    observers = [
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] _ in
        guard let self else { return }
        self.queue.async { self.emitRoute() }
      },
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
        guard let self, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: raw)
        else { return }
        self.queue.async { self.onInterruption(began: type == .began) }
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
        guard let self else { return }
        self.queue.async { self.rebuild() }
      },
      // The engine stops itself when the hardware's format changes, say from the phone's mic to the glasses'.
      center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] note in
        guard let self, let changed = note.object as? AVAudioEngine else { return }
        let which = ObjectIdentifier(changed)
        self.queue.async {
          guard let engine = self.engine, ObjectIdentifier(engine) == which, !engine.isRunning else { return }
          self.rebuild()
        }
      },
    ]
  }

  private func onInterruption(began: Bool) {
    guard wanted, interrupted != began else { return }
    interrupted = began
    emit(.interrupted(began))
    if began {
      // The person has moved on to a phone call: the rest of the reply isn't kept for later.
      tearDown()
      timeline.clear()
      lastClock = 0
    } else {
      retries = 0
      rebuild()
    }
  }

  private func emitRoute() {
    let now = VoiceEngine.route()
    emit(.route(name: now.name, kind: now.kind))
  }

  deinit {
    for o in observers { NotificationCenter.default.removeObserver(o) }
    meter?.cancel()
    engine?.stop()
  }
}
