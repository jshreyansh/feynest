import AVFoundation
import Foundation

/// What the engine tells JavaScript.
enum VoiceEvent: Sendable {
  case chunk(pcm: String, level: Double)
  case output(level: Double, playing: Bool, visemes: [String: Double])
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
  private var callKitManaged = false
  private var callKitSessionActive = false

  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var cuePlayer: AVAudioPlayerNode?
  private var cueFade: DispatchSourceTimer?
  private var cueFadeGen = 0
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
      if had && !callKitManaged { releaseSession() }
    }
  }

  /// Prepares the audio session before CallKit activates it (never calls setActive).
  func configureForCallKit() {
    queue.async { [self] in
      callKitManaged = true
      do {
        try configureSession(activate: false)
      } catch {
        emit(.failed("Couldn't prepare call audio: \(error.localizedDescription)"))
      }
    }
  }

  /// Called when CallKit's CXProviderDelegate activates the audio session.
  func didActivateCallKitSession() {
    queue.async { [self] in
      callKitManaged = true
      callKitSessionActive = true
      interrupted = false
      if wanted && engine == nil {
        do {
          try bringUp()
        } catch {
          tearDown()
          emit(.failed("The microphone didn't start: \(error.localizedDescription)"))
        }
      }
      emitRoute()
    }
  }

  /// Called when CallKit's CXProviderDelegate deactivates the audio session.
  func didDeactivateCallKitSession() {
    queue.async { [self] in
      callKitSessionActive = false
      callKitManaged = false
      tearDown()
      timeline.clear()
      lastClock = 0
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
      // Real speech owns the ear immediately; fade/clear any cue before scheduling reply audio.
      stopCueLocked(fadeMs: 0)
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
      stopCueLocked(fadeMs: 0)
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

  private func configureSession(activate: Bool = true) throws {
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
    if activate && !callKitManaged {
      try session.setActive(true)
    }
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
    if callKitManaged && !callKitSessionActive {
      try configureSession(activate: false)
      return
    }
    try configureSession(activate: !callKitManaged)

    generation += 1
    let id = generation
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    let cuePlayer = AVAudioPlayerNode()
    // Both players sit before voice processing: what either plays is part of the echo reference.
    engine.attach(player)
    engine.attach(cuePlayer)
    engine.connect(player, to: engine.mainMixerNode, format: playFormat)
    engine.connect(cuePlayer, to: engine.mainMixerNode, format: playFormat)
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
    self.cuePlayer = cuePlayer
    engine.prepare()
    try engine.start()
    player.play()
    cuePlayer.play()
    for samples in unheard { schedule(samples, on: player) }
    if !unheard.isEmpty { startMeter() }
    retries = 0
    emitRoute()
  }

  private func tearDown() {
    generation += 1
    stopCueLocked(fadeMs: 0)
    stopMeter()
    pending.removeAll(keepingCapacity: true)
    converter = nil
    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      cuePlayer?.stop()
      player?.stop()
      engine.stop()
    }
    cuePlayer = nil
    player = nil
    engine = nil
  }

  // MARK: - Dedicated Cue Mixer (outside PlaybackTimeline & visemes, inside AEC)

  func playCue(name: String, loop: Bool = false, volume: Double = 1.0) {
    queue.async { [self] in
      guard wanted, !interrupted, let cuePlayer, engine?.isRunning == true else { return }
      stopCueLocked(fadeMs: 0)
      let clamped = Float(max(0, min(1, volume.isFinite ? volume : 1)))
      guard let buffer = makeCueBuffer(name: name, paddedForLoop: loop) else { return }
      cuePlayer.volume = clamped
      if !cuePlayer.isPlaying { cuePlayer.play() }
      cuePlayer.scheduleBuffer(buffer, at: nil, options: loop ? .loops : [], completionHandler: nil)
    }
  }

  func stopCue(fadeMs: Double = 60) {
    queue.async { [self] in
      stopCueLocked(fadeMs: fadeMs)
    }
  }

  private func stopCueLocked(fadeMs: Double) {
    cueFade?.cancel()
    cueFade = nil
    cueFadeGen += 1
    guard let cuePlayer else { return }
    let ms = fadeMs.isFinite ? max(0, min(500, fadeMs)) : 0
    guard ms >= 10, cuePlayer.isPlaying, cuePlayer.volume > 0.001, engine?.isRunning == true else {
      cuePlayer.stop()
      cuePlayer.reset()
      cuePlayer.volume = 1
      if engine?.isRunning == true { cuePlayer.play() }
      return
    }
    let gen = cueFadeGen
    let steps = max(3, min(12, Int(ms / 10)))
    let startVol = cuePlayer.volume
    var step = 0
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: .milliseconds(max(5, Int(ms / Double(steps)))))
    timer.setEventHandler { [weak self] in
      guard let self, self.cueFadeGen == gen, let node = self.cuePlayer else {
        timer.cancel()
        return
      }
      step += 1
      if step >= steps {
        timer.cancel()
        self.cueFade = nil
        node.stop()
        node.reset()
        node.volume = 1
        if self.engine?.isRunning == true { node.play() }
      } else {
        node.volume = startVol * Float(steps - step) / Float(steps)
      }
    }
    cueFade = timer
    timer.resume()
  }

  private func makeCueBuffer(name: String, paddedForLoop: Bool) -> AVAudioPCMBuffer? {
    struct Note { let hz: Double?; let atMs: Int; let ms: Int; let gain: Float }
    let notes: [Note]
    switch name {
    case "shutter":
      notes = [Note(hz: nil, atMs: 0, ms: 14, gain: 0.10), Note(hz: nil, atMs: 52, ms: 20, gain: 0.07)]
    case "looking":
      notes = [Note(hz: 660, atMs: 0, ms: 80, gain: 0.055), Note(hz: 880, atMs: 95, ms: 95, gain: 0.045)]
    case "working", "thinking_pulse":
      notes = [Note(hz: 523, atMs: 0, ms: 80, gain: 0.045), Note(hz: 587, atMs: 95, ms: 95, gain: 0.035)]
    case "reconnecting":
      notes = [Note(hz: 330, atMs: 0, ms: 95, gain: 0.06), Note(hz: 262, atMs: 110, ms: 115, gain: 0.05)]
    case "heard", "barge_in":
      notes = [Note(hz: 988, atMs: 0, ms: 45, gain: 0.05)]
    case "ready":
      notes = [Note(hz: 523, atMs: 0, ms: 105, gain: 0.06), Note(hz: 784, atMs: 100, ms: 140, gain: 0.06)]
    case "warning", "attention":
      notes = [Note(hz: 659, atMs: 0, ms: 110, gain: 0.07), Note(hz: 494, atMs: 115, ms: 130, gain: 0.06)]
    default:
      notes = [Note(hz: 523, atMs: 0, ms: 80, gain: 0.045), Note(hz: 587, atMs: 95, ms: 95, gain: 0.035)]
    }
    let endMs = notes.map { $0.atMs + $0.ms }.max() ?? 180
    let totalMs = paddedForLoop ? max(endMs, 2400) : endMs
    let frameCount = Int(Double(totalMs) * VoiceEngine.rate / 1000.0)
    guard frameCount > 0,
      let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(frameCount)),
      let ch = buffer.floatChannelData?[0]
    else { return nil }
    buffer.frameLength = AVAudioFrameCount(frameCount)
    for i in 0..<frameCount { ch[i] = 0 }
    var seed: UInt64 = 7
    for n in notes {
      let from = Int(Double(n.atMs) * VoiceEngine.rate / 1000.0)
      let count = Int(Double(n.ms) * VoiceEngine.rate / 1000.0)
      var last: Float = 0
      for i in 0..<count where from + i < frameCount {
        let fade = Float(0.5 - 0.5 * cos(2.0 * Double.pi * Double(i) / Double(max(1, count - 1))))
        let v: Float
        if let hz = n.hz {
          let t = 2.0 * Double.pi * hz * Double(i) / VoiceEngine.rate
          v = Float(sin(t) * 0.88 + sin(2.0 * t) * 0.12)
        } else {
          seed = (seed &* 16_807) % 2_147_483_647
          last = last * 0.55 + (Float(Double(seed) / 2_147_483_647.0) * 2 - 1) * 0.45
          v = last
        }
        ch[from + i] = max(-1, min(1, ch[from + i] + v * fade * n.gain))
      }
    }
    return buffer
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

  // Formant-band heuristic; estimates articulation, not speech recognition.
  static func visemes(_ samples: [Float], level: Double) -> [String: Double] {
    let names = ["aa","ih","ou","ee","oh"]
    guard level > 0.02, samples.count > 2 else { return Dictionary(uniqueKeysWithValues: names.map { ($0,0.0) }) }
    let bands = [280.0,520,950,1650,2900].map { frequency -> Double in
      let c = 2*cos(2*Double.pi*frequency/24000); var a=0.0, b=0.0
      for (i,x) in samples.enumerated() { let h=0.5-0.5*cos(2*Double.pi*Double(i)/Double(samples.count-1)); let y=Double(x)*h+c*a-b; b=a; a=y }
      return sqrt(max(0,a*a+b*b-c*a*b))
    }
    let total=max(0.000001,bands.reduce(0,+)), b=bands.map { $0/total }
    var crossings=0; for i in 1..<samples.count { if (samples[i] >= 0) != (samples[i-1] >= 0) { crossings += 1 } }
    let z=Double(crossings)/Double(samples.count)
    let scores=[b[1]+b[2]*0.8,b[2]+b[3]*0.6,b[0]+b[1]*0.25,b[3]+b[4]*0.9+z,b[0]*0.5+b[1]]
    let peak=max(0.001,scores.max() ?? 1), energy=min(1,level*2.2)
    return Dictionary(uniqueKeysWithValues: zip(names,scores.map { pow($0/peak,4)*energy }))
  }
  private func measure() {
    let now = audibleClock()
    timeline.prune(at: now)
    if timeline.isIdle(at: now) { return stopMeter() }
    let window = timeline.window(at: now, frames: Int(VoiceEngine.rate * VoiceEngine.meterEvery))
    let level = VoiceEngine.level(window)
    emit(.output(level: level, playing: true, visemes: Self.visemes(Array(window), level: level)))
  }

  private func stopMeter() {
    guard let timer = meter else { return }
    timer.cancel()
    meter = nil
    emit(.output(level: 0, playing: false, visemes: Self.visemes([], level: 0)))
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
