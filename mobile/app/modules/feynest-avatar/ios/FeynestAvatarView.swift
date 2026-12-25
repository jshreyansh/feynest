import ExpoModulesCore
import UIKit
import WebKit

private final class WeakAvatarMessageHandler: NSObject, WKScriptMessageHandler {
  weak var view: FeynestAvatarView?
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    view?.receive(message)
  }
}

final class FeynestAvatarView: ExpoView, WKNavigationDelegate {
  let onStatus = EventDispatcher()
  private static weak var activeView: FeynestAvatarView?
  private let messages = WeakAvatarMessageHandler()
  private var webView: WKWebView?
  private var schemeHandler: AvatarSchemeHandler?
  private var observerTokens: [NSObjectProtocol] = []
  private var handlerAttached = false
  private var runtimeReady = false
  private var modelReady = false
  private var modelTask: Task<Void, Never>?
  private var scheduledReload: DispatchWorkItem?
  private var generation = UUID()
  private var requestedKey: String?
  private var pendingLocalURL: String?
  private var evaluatedLocalURL: String?
  private var audioWork: DispatchWorkItem?
  private var latestAudio = 0.0
  private var lastAudioTime = 0.0
  private var reportedResourceError: String?

  private var watchdog: DispatchWorkItem?
  private var retriedBoot = false
  private var latestVisemes: [String: Double]?
  var framing = "full" { didSet { if ["full", "half"].contains(framing) { call("setFraming", [framing]) } } }
  var companion = "her" { didSet { if oldValue != companion { scheduleReload() } } }
  var state = "idle" { didSet { if oldValue != state { syncState() } } }
  var modelUrl = "" { didSet { if oldValue != modelUrl { scheduleReload() } } }
  var modelSha256 = "" { didSet { if oldValue != modelSha256 { scheduleReload() } } }
  var modelBytes = 0 { didSet { if oldValue != modelBytes { scheduleReload() } } }
  var paused = false { didSet { syncPaused() } }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    backgroundColor = .clear
    messages.view = self
    let owner = Bundle(for: FeynestAvatarView.self)
    guard let bundleURL = owner.url(forResource: "FeynestAvatarResources", withExtension: "bundle")
      ?? Bundle.main.url(forResource: "FeynestAvatarResources", withExtension: "bundle"),
      let resources = Bundle(url: bundleURL)?.resourceURL else {
      reportedResourceError = "FeynestAvatarResources.bundle is missing. Rebuild the native app."
      return
    }
    let configuration = WKWebViewConfiguration()
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = []
    let handler = AvatarSchemeHandler(resources: resources)
    schemeHandler = handler
    configuration.setURLSchemeHandler(handler, forURLScheme: "feynest-asset")
    configuration.userContentController.add(messages, name: "feynestAvatar")
    handlerAttached = true
    let web = WKWebView(frame: .zero, configuration: configuration)
    web.isOpaque = false; web.backgroundColor = .clear
    web.scrollView.backgroundColor = .clear
    web.scrollView.isScrollEnabled = false; web.scrollView.bounces = false
    web.navigationDelegate = self
    webView = web; addSubview(web)
    for name in [UIApplication.didEnterBackgroundNotification, UIApplication.willResignActiveNotification,
                 UIApplication.didBecomeActiveNotification] {
      observerTokens.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.syncPaused()
      })
    }
    armWatchdog()
    web.load(URLRequest(url: URL(string: "feynest-asset://app/index.html")!))
  }
  private func armWatchdog() {
    watchdog?.cancel()
    let item = DispatchWorkItem { [weak self] in
      guard let self, !self.runtimeReady else { return }
      if !self.retriedBoot { self.retriedBoot = true; self.webView?.reload(); self.armWatchdog() }
      else { self.emit("error", message: "Avatar renderer did not wake up. Reopen the companion.") }
    }
    watchdog = item; DispatchQueue.main.asyncAfter(deadline: .now() + 8, execute: item)
  }
  override func layoutSubviews() { super.layoutSubviews(); webView?.frame = bounds }
  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      if let error = reportedResourceError { emit("error", message: error); return }
      if !handlerAttached {
        webView?.configuration.userContentController.add(messages, name: "feynestAvatar")
        handlerAttached = true
        // A runtime boot event could have happened while detached. Reload to
        // establish a new explicit ready handshake rather than guessing readiness.
        runtimeReady = false; modelReady = false; requestedKey = nil
        pendingLocalURL = nil; evaluatedLocalURL = nil
        webView?.reload()
      }
      Self.activeView = self
      syncPaused(); scheduleReload()
    } else {
      syncPaused()
      if Self.activeView === self { Self.activeView = nil }
      audioWork?.cancel(); audioWork = nil
      modelTask?.cancel(); modelTask = nil
      scheduledReload?.cancel(); scheduledReload = nil
      generation = UUID(); requestedKey = nil
      webView?.configuration.userContentController.removeScriptMessageHandler(forName: "feynestAvatar")
      handlerAttached = false
    }
  }
  deinit {
    watchdog?.cancel(); modelTask?.cancel(); scheduledReload?.cancel(); audioWork?.cancel()
    for token in observerTokens { NotificationCenter.default.removeObserver(token) }
    webView?.configuration.userContentController.removeScriptMessageHandler(forName: "feynestAvatar")
    webView?.navigationDelegate = nil
    webView?.stopLoading()
  }

  private func emit(_ phase: String, progress: AvatarAssetStore.Progress? = nil, message: String? = nil) {
    var event: [String: Any] = ["phase": phase]
    if let progress {
      event["progress"] = progress.fraction; event["loadedBytes"] = progress.loadedBytes; event["totalBytes"] = progress.totalBytes
    }
    if let message { event["message"] = message }
    onStatus(event)
  }
  private func scheduleReload() {
    scheduledReload?.cancel()
    let item = DispatchWorkItem { [weak self] in self?.reloadModel() }
    scheduledReload = item
    DispatchQueue.main.async(execute: item)
  }
  private func reloadModel() {
    guard window != nil, webView != nil else { return }
    // React props arrive independently. Wait for the complete manifest tuple.
    guard !modelUrl.isEmpty, !modelSha256.isEmpty, modelBytes > 0 else { emit("idle"); return }
    guard AvatarAssetStore.validCompanion(companion) else {
      modelTask?.cancel(); generation = UUID(); requestedKey = nil
      pendingLocalURL = nil
      emit("error", message: "Invalid companion identifier."); return
    }
    let key = "\(companion)|\(modelUrl)|\(modelSha256.lowercased())|\(modelBytes)"
    guard key != requestedKey else { return }
    requestedKey = key
    modelTask?.cancel(); generation = UUID()
    let token = generation, selected = companion, remote = modelUrl, hash = modelSha256, bytes = modelBytes
    pendingLocalURL = nil; evaluatedLocalURL = nil; modelReady = false
    emit("downloading", progress: .init(fraction: 0, loadedBytes: 0, totalBytes: Int64(bytes)))
    modelTask = Task { [weak self] in
      do {
        let file = try await AvatarAssetStore.shared.prepare(companion: selected, url: remote, sha256: hash, expectedBytes: bytes) { [weak self] progress in
          DispatchQueue.main.async {
            guard let self, self.generation == token, self.window != nil else { return }
            self.emit("downloading", progress: progress)
          }
        }
        guard !Task.isCancelled else { return }
        await MainActor.run { [weak self] in
          guard let self, self.generation == token, self.window != nil else { return }
          self.pendingLocalURL = "feynest-asset://models/\(file.lastPathComponent)"
          self.emit("parsing"); self.tryLoadPendingModel()
        }
      } catch {
        guard !Task.isCancelled else { return }
        await MainActor.run { [weak self] in
          guard let self, self.generation == token, self.window != nil else { return }
          self.requestedKey = nil
          self.emit("error", message: error.localizedDescription)
        }
      }
    }
  }
  private func call(_ method: String, _ arguments: [Any]) {
    guard runtimeReady, let webView else { return }
    do {
      let json = try JSONSerialization.data(withJSONObject: arguments, options: [.fragmentsAllowed])
      guard let literal = String(data: json, encoding: .utf8) else { throw AvatarAssetError(message: "Cannot encode avatar command.") }
      let token = generation
      webView.evaluateJavaScript("window.FeynestAvatar?.\(method)(...\(literal))") { [weak self] _, error in
        guard let self, self.generation == token, self.window != nil else { return }
        if let error, !self.modelReady { self.emit("error", message: "Avatar command failed: \(error.localizedDescription)") }
      }
    } catch { emit("error", message: error.localizedDescription) }
  }
  private func tryLoadPendingModel() {
    guard runtimeReady, let url = pendingLocalURL, evaluatedLocalURL != url else { return }
    evaluatedLocalURL = url
    syncState(); syncPaused()
    // Return undefined to WebKit; Promise objects are not a bridge return type.
    do {
      let data = try JSONSerialization.data(withJSONObject: [url])
      let args = String(decoding: data, as: UTF8.self)
      webView?.evaluateJavaScript("window.FeynestAvatar.loadModel(...\(args)).catch(function(){}); void 0;") { [weak self] _, error in
        if let error { self?.emit("error", message: error.localizedDescription) }
      }
    } catch { emit("error", message: error.localizedDescription) }
  }
  private func syncState() {
    guard ["idle", "listening", "working", "speaking", "confirming"].contains(state) else {
      emit("error", message: "Unknown companion animation state."); return
    }
    call("setState", [state])
  }
  private func syncPaused() {
    let shouldPause = paused || window == nil || UIApplication.shared.applicationState != .active
    if shouldPause { audioWork?.cancel(); audioWork = nil; latestAudio = 0 }
    call("setPaused", [shouldPause])
  }
  fileprivate func receive(_ message: WKScriptMessage) {
    guard message.name == "feynestAvatar", message.frameInfo.isMainFrame,
          message.frameInfo.securityOrigin.protocol == "feynest-asset",
          message.frameInfo.securityOrigin.host == "app",
          let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    switch type {
    case "runtime-ready":
      runtimeReady = true; watchdog?.cancel(); call("setFraming", [framing]); syncState(); syncPaused(); tryLoadPendingModel()
    case "ready":
      guard body["url"] as? String == pendingLocalURL else { return }
      modelReady = true; emit("ready", progress: .init(fraction: 1, loadedBytes: Int64(modelBytes), totalBytes: Int64(modelBytes)))
    case "loading":
      if body["url"] as? String == pendingLocalURL { emit("parsing") }
    case "error":
      if let failedURL = body["url"] as? String, failedURL != pendingLocalURL { return }
      modelReady = false; emit("error", message: body["message"] as? String ?? "Avatar runtime failed.")
    case "context-lost":
      emit("error", message: "Avatar graphics context lost; waiting for restoration.")
    case "context-restored":
      if modelReady { emit("ready") } else { emit("parsing") }
    default: break
    }
  }
  static func triggerGesture(_ name: String) {
    guard ["wave","spin","dance","nod","bow","celebrate","shrug","think"].contains(name) else { return }
    DispatchQueue.main.async { Self.activeView?.call("triggerGesture", [name]) }
  }
  static func setVisemes(_ values: [Double]) {
    guard values.count == 5, values.allSatisfy({ $0.isFinite }) else { return }
    let weights = Dictionary(uniqueKeysWithValues: zip(["aa","ih","ou","ee","oh"], values.map { min(1,max(0,$0)) }))
    DispatchQueue.main.async { guard let view = Self.activeView else { return }; view.latestVisemes = weights; view.queueAudio(view.latestAudio) }
  }
  static func setAudioLevel(_ value: Double) {
    guard value.isFinite else { return }
    let level = min(1, max(0, value))
    DispatchQueue.main.async { Self.activeView?.queueAudio(level) }
  }
  private func queueAudio(_ level: Double) {
    guard modelReady, !paused, window != nil, UIApplication.shared.applicationState == .active else { return }
    latestAudio = level
    guard audioWork == nil else { return }
    let delay = max(0, 1.0 / 30.0 - (ProcessInfo.processInfo.systemUptime - lastAudioTime))
    let item = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.audioWork = nil; self.lastAudioTime = ProcessInfo.processInfo.systemUptime
      self.call("setAudioLevel", [self.latestAudio]); if let weights = self.latestVisemes { self.call("setVisemes", [weights]); self.latestVisemes = nil }
    }
    audioWork = item
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
  }
  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let url = navigationAction.request.url
    decisionHandler(url?.scheme == "feynest-asset" && url?.host == "app" && url?.path == "/index.html" ? .allow : .cancel)
  }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { emit("error", message: error.localizedDescription) }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { emit("error", message: error.localizedDescription) }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    runtimeReady = false; modelReady = false; evaluatedLocalURL = nil
    emit("parsing", message: "Restarting avatar renderer after memory pressure.")
    webView.reload()
  }
}
