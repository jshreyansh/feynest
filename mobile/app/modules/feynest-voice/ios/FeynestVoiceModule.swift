import ExpoModulesCore

/// The module only sends events through this, and `sendEvent` may be called from any thread.
private struct EventSink: @unchecked Sendable {
  weak var module: FeynestVoiceModule?

  func send(_ event: VoiceEvent) {
    switch event {
    case .chunk(let pcm, let level): module?.sendEvent("onAudioChunk", ["pcmBase64": pcm, "level": level])
    case .output(let level, let playing): module?.sendEvent("onOutputLevel", ["level": level, "playing": playing])
    case .route(let name, let kind): module?.sendEvent("onRouteChange", ["name": name, "kind": kind])
    case .interrupted(let active): module?.sendEvent("onInterruption", ["active": active])
    case .failed(let message): module?.sendEvent("onAudioError", ["message": message])
    }
  }
}

/// Feynest's live voice: 24 kHz mono PCM16 in and out, echo cancelled by the
/// iPhone's own voice processing. `index.ts` is the only caller.
public class FeynestVoiceModule: Module {
  private lazy var engine: VoiceEngine = {
    let sink = EventSink(module: self)
    return VoiceEngine { sink.send($0) }
  }()

  public func definition() -> ModuleDefinition {
    Name("FeynestVoice")

    Events("onAudioChunk", "onOutputLevel", "onRouteChange", "onInterruption", "onAudioError")

    let engine = self.engine

    OnCreate { _ = engine }

    OnDestroy { engine.stop() }

    // These only join the engine's queue, so they happen in the order they were called.
    Function("start") { engine.start() }
    Function("pause") { engine.pause() }
    Function("stop") { engine.stop() }

    AsyncFunction("settled") { () async throws in
      try await engine.settled()
    }

    Function("beginReply") { engine.beginReply() }
    Function("playPcmChunk") { (base64: String) in engine.play(base64: base64) }
    Function("flushPlayback") { () -> Double in engine.flush() }
    Function("setMuted") { (muted: Bool) in engine.setMuted(muted) }
    Function("setSpeakerOutput") { (useSpeaker: Bool) in engine.setSpeaker(useSpeaker) }
    Function("getAudioRoute") { () -> [String: String] in
      let route = VoiceEngine.route()
      return ["name": route.name, "kind": route.kind]
    }
  }
}
