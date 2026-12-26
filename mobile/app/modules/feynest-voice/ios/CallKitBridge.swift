import AVFoundation
import CallKit
import Foundation
import Intents
import PushKit

/// Native CallKit + PushKit VoIP + Siri INStartCallIntent coordinator for Feynest.
///
/// Key Apple platform invariants:
/// 1. Every PushKit VoIP push MUST synchronously call `provider.reportNewIncomingCall`
///    before calling `completion()` (iOS 13+ terminates apps that skip it).
/// 2. Cold-start incoming calls, answered actions, VoIP tokens, and Siri call intents
///    are buffered until JS attaches its listeners and flushes them.
/// 3. CallKit owns `AVAudioSession` activation/deactivation during a call; `VoiceEngine`
///    defers `AVAudioEngine` startup until `provider(_:didActivate:)`.
final class CallKitBridge: NSObject, CXProviderDelegate, PKPushRegistryDelegate, @unchecked Sendable {
  static let shared = CallKitBridge()

  private let lock = NSLock()
  private let callController = CXCallController()
  private var provider: CXProvider?
  private var pushRegistry: PKPushRegistry?
  private var started = false

  private weak var voiceEngine: VoiceEngine?
  private var sink: ((String, [String: Any]) -> Void)?
  private var observerReady = false
  private var pendingEvents: [(String, [String: Any])] = []

  private var activeCallUUID: UUID?
  private var voipToken: String?
  private var voipSandbox: Bool = CallKitBridge.detectSandbox()
  private var siriObserver: NSObjectProtocol?

  private override init() {
    super.init()
  }

  // MARK: - Lifecycle & Wiring

  func start() {
    lock.lock()
    if started {
      lock.unlock()
      return
    }
    started = true
    let config = CXProviderConfiguration()
    config.supportsVideo = false
    config.maximumCallsPerCallGroup = 1
    config.maximumCallGroups = 1
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false
    let cxProvider = CXProvider(configuration: config)
    cxProvider.setDelegate(self, queue: nil)
    self.provider = cxProvider
    self.siriObserver = NotificationCenter.default.addObserver(
      forName: Notification.Name("si.feynest.siri.startCall"),
      object: nil,
      queue: nil
    ) { [weak self] notification in
      guard let self else { return }
      let handled = self.handleAppIntentStartCall()
      if handled, let probe = notification.userInfo?["probe"] as? NSMutableDictionary {
        probe["handled"] = true
      }
    }
    lock.unlock()

    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let registry = PKPushRegistry(queue: .main)
      registry.delegate = self
      registry.desiredPushTypes = [.voIP]
      self.lock.lock()
      self.pushRegistry = registry
      self.lock.unlock()
    }
  }

  func attach(engine: VoiceEngine, sink: @escaping (String, [String: Any]) -> Void) {
    start()
    lock.lock()
    self.voiceEngine = engine
    self.sink = sink
    lock.unlock()
  }

  func detach() {
    lock.lock()
    self.sink = nil
    self.observerReady = false
    lock.unlock()
  }

  func flushPendingEvents() {
    lock.lock()
    observerReady = true
    let queued = pendingEvents
    pendingEvents.removeAll()
    let emit = sink
    lock.unlock()

    guard let emit else { return }
    for (name, body) in queued {
      emit(name, body)
    }
  }

  private func sendOrQueue(_ name: String, body: [String: Any]) {
    lock.lock()
    let emit = sink
    let ready = observerReady
    if !ready || emit == nil {
      pendingEvents.append((name, body))
      if pendingEvents.count > 16 {
        pendingEvents.removeFirst(pendingEvents.count - 16)
      }
      lock.unlock()
      return
    }
    lock.unlock()
    emit?(name, body)
  }

  // MARK: - Queries & Controls from JS

  func isAvailable() -> Bool {
    return true
  }

  func currentVoipToken() -> [String: Any] {
    lock.lock()
    let token = voipToken
    let sandbox = voipSandbox
    lock.unlock()
    return [
      "token": token ?? NSNull(),
      "sandbox": sandbox,
    ]
  }

  func startOutgoingCall(displayName: String, completion: @escaping (String?) -> Void) {
    start()
    let label = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
    let name = label.isEmpty ? "Feynest" : String(label.prefix(60))

    lock.lock()
    if let existing = activeCallUUID {
      lock.unlock()
      completion(existing.uuidString)
      return
    }
    let uuid = UUID()
    activeCallUUID = uuid
    let cxProvider = provider
    lock.unlock()

    let handle = CXHandle(type: .generic, value: name)
    let action = CXStartCallAction(call: uuid, handle: handle)
    action.isVideo = false
    action.contactIdentifier = name
    let transaction = CXTransaction(action: action)

    callController.request(transaction) { [weak self] error in
      guard let self else {
        completion(nil)
        return
      }
      if error != nil {
        self.lock.lock()
        if self.activeCallUUID == uuid { self.activeCallUUID = nil }
        self.lock.unlock()
        completion(nil)
        return
      }
      let update = CXCallUpdate()
      update.remoteHandle = handle
      update.localizedCallerName = name
      update.hasVideo = false
      update.supportsHolding = false
      update.supportsGrouping = false
      update.supportsUngrouping = false
      update.supportsDTMF = false
      cxProvider?.reportCall(with: uuid, updated: update)
      cxProvider?.reportOutgoingCall(with: uuid, startedConnectingAt: Date())
      cxProvider?.reportOutgoingCall(with: uuid, connectedAt: Date())
      completion(uuid.uuidString)
    }
  }

  func endCall(uuidString: String?, completion: @escaping () -> Void) {
    lock.lock()
    let target: UUID?
    if let uuidString, let parsed = UUID(uuidString: uuidString) {
      target = parsed
    } else {
      target = activeCallUUID
    }
    lock.unlock()

    guard let uuid = target else {
      completion()
      return
    }
    let action = CXEndCallAction(call: uuid)
    callController.request(CXTransaction(action: action)) { [weak self] _ in
      self?.lock.lock()
      if self?.activeCallUUID == uuid { self?.activeCallUUID = nil }
      self?.lock.unlock()
      completion()
    }
  }

  func setMuted(_ muted: Bool, completion: @escaping () -> Void) {
    lock.lock()
    let uuid = activeCallUUID
    lock.unlock()
    guard let uuid else {
      completion()
      return
    }
    let action = CXSetMutedCallAction(call: uuid, muted: muted)
    callController.request(CXTransaction(action: action)) { _ in
      completion()
    }
  }

  // MARK: - Siri AppIntents & INStartCallIntent

  @discardableResult
  func handleAppIntentStartCall() -> Bool {
    lock.lock()
    let ready = observerReady && sink != nil
    lock.unlock()
    sendOrQueue("onSiriCallRequested", body: [:])
    return ready
  }

  @discardableResult
  func handleUserActivity(_ userActivity: NSUserActivity) -> Bool {
    guard let intent = userActivity.interaction?.intent as? INStartCallIntent else {
      return false
    }
    let contact = intent.contacts?.first
    let rawName = contact?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let targetName = rawName.isEmpty ? nil : String(rawName.prefix(60))
    var payload: [String: Any] = [:]
    if let targetName { payload["targetName"] = targetName }
    sendOrQueue("onSiriCallRequested", body: payload)
    return true
  }

  func donateSiriCallShortcut(companionName: String) {
    let trimmed = companionName.trimmingCharacters(in: .whitespacesAndNewlines)
    let name = trimmed.isEmpty ? "Feynest" : String(trimmed.prefix(60))
    DispatchQueue.global(qos: .utility).async {
      let handle = INPersonHandle(value: name, type: .unknown)
      let person = INPerson(
        personHandle: handle,
        nameComponents: nil,
        displayName: name,
        image: nil,
        contactIdentifier: nil,
        customIdentifier: "feynest.companion"
      )
      let intent = INStartCallIntent(
        callRecordFilter: nil,
        callRecordToCallBack: nil,
        audioRoute: .bluetoothAudioRoute,
        destinationType: .normal,
        contacts: [person],
        callCapability: .audioCall
      )
      intent.suggestedInvocationPhrase = "Talk to \(name) in Feynest"
      let interaction = INInteraction(intent: intent, response: nil)
      interaction.donate { _ in }
    }
  }

  // MARK: - PKPushRegistryDelegate

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    guard type == .voIP else { return }
    let hex = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    let sandbox = CallKitBridge.detectSandbox()
    lock.lock()
    voipToken = hex.isEmpty ? nil : hex
    voipSandbox = sandbox
    lock.unlock()
    sendOrQueue("onVoipToken", body: [
      "token": hex.isEmpty ? NSNull() : hex,
      "sandbox": sandbox,
    ])
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP else { return }
    let sandbox = CallKitBridge.detectSandbox()
    lock.lock()
    voipToken = nil
    voipSandbox = sandbox
    lock.unlock()
    sendOrQueue("onVoipToken", body: [
      "token": NSNull(),
      "sandbox": sandbox,
    ])
  }

  func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    guard type == .voIP else {
      completion()
      return
    }
    start()

    let dict = payload.dictionaryPayload["feynest"] as? [String: Any] ?? [:]
    let rawCaller = (dict["callerName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let callerName = rawCaller.isEmpty ? "Feynest Agent" : String(rawCaller.prefix(60))
    let roomId = dict["roomId"] as? String
    let terminalId = dict["terminalId"] as? String
    let kind = dict["kind"] as? String

    let uuid = UUID()
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: callerName)
    update.localizedCallerName = callerName
    update.hasVideo = false
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    lock.lock()
    let cxProvider = provider
    // A call that's already up stays the active one until this one is answered.
    if activeCallUUID == nil { activeCallUUID = uuid }
    lock.unlock()

    var event: [String: Any] = [
      "uuid": uuid.uuidString,
      "callerName": callerName,
    ]
    if let roomId, !roomId.isEmpty { event["roomId"] = roomId }
    if let terminalId, !terminalId.isEmpty { event["terminalId"] = terminalId }
    if let kind, !kind.isEmpty { event["kind"] = kind }
    sendOrQueue("onIncomingCall", body: event)

    // Apple iOS 13+ mandate: ALWAYS report a CallKit incoming call synchronously before completion().
    if let cxProvider {
      cxProvider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
        if error != nil {
          self?.lock.lock()
          if self?.activeCallUUID == uuid { self?.activeCallUUID = nil }
          self?.lock.unlock()
        }
        completion()
      }
    } else {
      completion()
    }
  }

  // MARK: - CXProviderDelegate

  func providerDidReset(_ provider: CXProvider) {
    lock.lock()
    let previous = activeCallUUID
    activeCallUUID = nil
    let engine = voiceEngine
    lock.unlock()

    engine?.didDeactivateCallKitSession()
    engine?.stop()
    if let previous {
      sendOrQueue("onCallEnded", body: ["uuid": previous.uuidString])
    }
  }

  func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    lock.lock()
    activeCallUUID = action.callUUID
    let engine = voiceEngine
    lock.unlock()

    engine?.configureForCallKit()
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    lock.lock()
    activeCallUUID = action.callUUID
    let engine = voiceEngine
    lock.unlock()

    engine?.configureForCallKit()
    sendOrQueue("onCallAnswered", body: ["uuid": action.callUUID.uuidString])
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    lock.lock()
    let engine = voiceEngine
    lock.unlock()

    engine?.setMuted(action.isMuted)
    sendOrQueue("onCallMuted", body: [
      "uuid": action.callUUID.uuidString,
      "muted": action.isMuted,
    ])
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    lock.lock()
    // Turning away a second call must not silence the one that's up.
    let anotherIsUp = activeCallUUID != nil && activeCallUUID != action.callUUID
    if !anotherIsUp { activeCallUUID = nil }
    let engine = voiceEngine
    lock.unlock()

    if !anotherIsUp { engine?.stop() }
    sendOrQueue("onCallEnded", body: ["uuid": action.callUUID.uuidString])
    action.fulfill()
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    lock.lock()
    let engine = voiceEngine
    lock.unlock()
    engine?.didActivateCallKitSession()
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    lock.lock()
    let engine = voiceEngine
    lock.unlock()
    engine?.didDeactivateCallKitSession()
  }

  // MARK: - Environment Detection

  private static func detectSandbox() -> Bool {
    #if DEBUG
      return true
    #else
      guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
        let data = try? Data(contentsOf: url),
        let text = String(data: data, encoding: .isoLatin1)
      else {
        return false
      }
      return text.range(of: "<key>aps-environment</key>\\s*<string>development</string>", options: .regularExpression) != nil
    #endif
  }
}
