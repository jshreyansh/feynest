import ExpoModulesCore
import Network

/// The module only sends events through this, and `sendEvent` may be called from any thread.
private struct EventSink: @unchecked Sendable {
  weak var module: FeynestVoiceModule?

  func send(_ event: VoiceEvent) {
    switch event {
    case .chunk(let pcm, let level): module?.sendEvent("onAudioChunk", ["pcmBase64": pcm, "level": level])
    case .output(let level, let playing, let visemes): module?.sendEvent("onOutputLevel", ["level": level, "playing": playing, "visemes": visemes])
    case .route(let name, let kind): module?.sendEvent("onRouteChange", ["name": name, "kind": kind])
    case .interrupted(let active): module?.sendEvent("onInterruption", ["active": active])
    case .failed(let message): module?.sendEvent("onAudioError", ["message": message])
    }
  }

  func sendRaw(_ name: String, _ body: [String: Any]) {
    module?.sendEvent(name, body)
  }
}

/// Feynest's live voice + CallKit / PushKit VoIP / Siri bridge.
/// 24 kHz mono PCM16 in and out, echo cancelled by the iPhone's own voice processing.
public class FeynestVoiceModule: Module {
  private lazy var sink: EventSink = EventSink(module: self)

  private lazy var engine: VoiceEngine = {
    let sink = self.sink
    return VoiceEngine { sink.send($0) }
  }()

  private var pathMonitor: NWPathMonitor?
  private let pathQueue = DispatchQueue(label: "si.feynest.voice.netpath")
  private var lastPathKey: String = ""

  private func startNetworkMonitor() {
    guard pathMonitor == nil else { return }
    let monitor = NWPathMonitor()
    let sink = self.sink
    monitor.pathUpdateHandler = { [weak self] path in
      let status = path.status == .satisfied ? "satisfied" : "unsatisfied"
      let kind: String
      if path.usesInterfaceType(.wifi) { kind = "wifi" }
      else if path.usesInterfaceType(.cellular) { kind = "cellular" }
      else { kind = "other" }
      let key = "\(status):\(kind)"
      guard let self, self.lastPathKey != key else { return }
      self.lastPathKey = key
      sink.sendRaw("onNetworkPath", ["status": status, "kind": kind])
    }
    monitor.start(queue: pathQueue)
    pathMonitor = monitor
  }

  private func stopNetworkMonitor() {
    pathMonitor?.cancel()
    pathMonitor = nil
    lastPathKey = ""
  }

  public func definition() -> ModuleDefinition {
    Name("FeynestVoice")

    Events(
      "onAudioChunk",
      "onOutputLevel",
      "onRouteChange",
      "onInterruption",
      "onAudioError",
      "onVoipToken",
      "onIncomingCall",
      "onCallAnswered",
      "onCallEnded",
      "onCallMuted",
      "onSiriCallRequested",
      "onNetworkPath"
    )

    OnCreate {
      let sink = self.sink
      CallKitBridge.shared.attach(engine: self.engine) { name, body in
        sink.sendRaw(name, body)
      }
      self.startNetworkMonitor()
    }

    OnDestroy {
      self.stopNetworkMonitor()
      CallKitBridge.shared.detach()
      self.engine.stop()
    }

    // Audio engine controls
    Function("start") { self.engine.start() }
    Function("pause") { self.engine.pause() }
    Function("stop") { self.engine.stop() }

    AsyncFunction("settled") { () async throws in
      try await self.engine.settled()
    }

    Function("beginReply") { self.engine.beginReply() }
    Function("playPcmChunk") { (base64: String) in self.engine.play(base64: base64) }
    Function("flushPlayback") { () -> Double in self.engine.flush() }
    Function("playCue") { (name: String, loop: Bool, volume: Double) in
      self.engine.playCue(name: name, loop: loop, volume: volume)
    }
    Function("stopCue") { (fadeMs: Double) in
      self.engine.stopCue(fadeMs: fadeMs)
    }
    Function("setMuted") { (muted: Bool) in self.engine.setMuted(muted) }
    Function("setSpeakerOutput") { (useSpeaker: Bool) in self.engine.setSpeaker(useSpeaker) }
    Function("getAudioRoute") { () -> [String: String] in
      let route = VoiceEngine.route()
      return ["name": route.name, "kind": route.kind]
    }

    // CallKit, PushKit VoIP & Siri controls
    Function("isCallKitAvailable") { () -> Bool in
      return CallKitBridge.shared.isAvailable()
    }

    AsyncFunction("startOutgoingCall") { (displayName: String, promise: Promise) in
      CallKitBridge.shared.startOutgoingCall(displayName: displayName) { uuid in
        promise.resolve(uuid)
      }
    }

    AsyncFunction("endNativeCall") { (uuid: String?, promise: Promise) in
      CallKitBridge.shared.endCall(uuidString: uuid) {
        promise.resolve(nil)
      }
    }

    AsyncFunction("setCallMuted") { (muted: Bool, promise: Promise) in
      CallKitBridge.shared.setMuted(muted) {
        promise.resolve(nil)
      }
    }

    Function("getVoipToken") { () -> [String: Any] in
      return CallKitBridge.shared.currentVoipToken()
    }

    Function("donateSiriCallShortcut") { (companionName: String) in
      CallKitBridge.shared.donateSiriCallShortcut(companionName: companionName)
    }

    Function("flushPendingCallEvents") {
      CallKitBridge.shared.flushPendingEvents()
    }
  }
}
