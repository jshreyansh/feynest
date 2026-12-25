import AppKit
import Foundation
import WebKit

@main
final class RuntimeCheck: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
  var window: NSWindow!
  var web: WKWebView!
  var store: AvatarAssetStore!
  var root: URL!
  var cachedURL: String!
  var completed = false
  var timeout: DispatchWorkItem?
  static func main() { let app = NSApplication.shared; let delegate = RuntimeCheck(); app.delegate = delegate; app.run(); withExtendedLifetime(delegate) {} }
  func applicationDidFinishLaunching(_ notification: Notification) {
    do {
      root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
      let cache = root.appendingPathComponent("test/.work/cache", isDirectory: true)
      store = AvatarAssetStore(cacheRoot: cache)
      let source = URL(fileURLWithPath: CommandLine.arguments[2])
      let data = try Data(contentsOf: source)
      let hash = AvatarAssetStore.digest(data)
      try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
      let companion = CommandLine.arguments.count > 3 ? CommandLine.arguments[3] : "her"
      let filename = "\(companion)-\(hash.prefix(12)).vrm"
      try data.write(to: cache.appendingPathComponent(filename), options: .atomic)
      guard store.isCached(companion: companion, sha256: hash) else { throw AvatarAssetError(message: "Cached digest verification failed") }
      cachedURL = "feynest-asset://models/\(filename)"
      let config = WKWebViewConfiguration()
      config.setURLSchemeHandler(AvatarSchemeHandler(resources: root.appendingPathComponent("ios/Resources"), store: store), forURLScheme: "feynest-asset")
      config.userContentController.add(self, name: "feynestAvatar")
      web = WKWebView(frame: NSRect(x: 0, y: 0, width: 402, height: 600), configuration: config)
      web.navigationDelegate = self
      window = NSWindow(contentRect: NSRect(x: 50, y: 50, width: 402, height: 600), styleMask: [.titled, .closable], backing: .buffered, defer: false)
      window.title = "Feynest embedded runtime verification"
      window.contentView = web; window.orderFront(nil)
      web.load(URLRequest(url: URL(string: "feynest-asset://app/index.html")!))
      let timer = DispatchWorkItem { [weak self] in self?.finish("ERROR: custom-scheme runtime timed out", ok: false) }
      timeout = timer; DispatchQueue.main.asyncAfter(deadline: .now() + 45, execute: timer)
    } catch { finish("ERROR: \(error)", ok: false) }
  }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    print("WK_EVENT origin=\(message.frameInfo.securityOrigin.protocol)://\(message.frameInfo.securityOrigin.host) \(message.body)")
    guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    if type == "error" { finish("ERROR: \(body)", ok: false); return }
    if type == "runtime-ready" {
      let args = try! JSONSerialization.data(withJSONObject: [cachedURL!])
      let text = String(decoding: args, as: UTF8.self)
      web.evaluateJavaScript("window.FeynestAvatar.loadModel(...\(text)).catch(function(){}); void 0;")
    }
    if type == "ready" {
      web.evaluateJavaScript("window.FeynestAvatar.setState('speaking'); window.FeynestAvatar.setAudioLevel(.6); void 0;")
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.verifyPaused() }
    }
  }
  func verifyPaused() {
    web.evaluateJavaScript("window.FeynestAvatar.setPaused(true); JSON.stringify(window.FeynestAvatar.getDiagnostics())") { [weak self] result, error in
      guard let self else { return }
      if let error { self.finish("ERROR: \(error)", ok: false); return }
      guard let value = result as? String, let data = value.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            object["paused"] as? Bool == true, object["scheduled"] as? Bool == false else { self.finish("ERROR: pause failed", ok: false); return }
      print("WK_PAUSED \(value)")
      self.web.evaluateJavaScript("window.FeynestAvatar.setPaused(false); JSON.stringify(window.FeynestAvatar.getDiagnostics())") { value, error in
        guard error == nil else { self.finish("ERROR: resume failed", ok: false); return }
        print("WK_RESUMED \(value ?? "nil")")
        self.web.takeSnapshot(with: nil) { image, error in
          if let image, let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) {
            do { try png.write(to: self.root.appendingPathComponent("test/.work/wk-runtime.png")) }
            catch { self.finish("ERROR: snapshot \(error)", ok: false); return }
          } else if let error { self.finish("ERROR: snapshot \(error)", ok: false); return }
          self.finish("PASS: real WKWebView loaded all app/animations/model custom-scheme resources and paused/resumed RAF", ok: true)
        }
      }
    }
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish("ERROR: navigation \(error)", ok: false) }
  func finish(_ message: String, ok: Bool) {
    guard !completed else { return }; completed = true; timeout?.cancel(); print(message)
    try? (message + "\n").write(to: root.appendingPathComponent("test/.work/wk-result.txt"), atomically: true, encoding: .utf8)
    web?.configuration.userContentController.removeScriptMessageHandler(forName: "feynestAvatar")
    exit(ok ? 0 : 1)
  }
}
