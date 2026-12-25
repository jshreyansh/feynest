import Foundation
import WebKit

/// Serves bundled runtime assets and validated slug/hash model-cache filenames only.
/// Cancellation and WKURLSchemeTask callbacks are serialized on the main queue.
final class AvatarSchemeHandler: NSObject, WKURLSchemeHandler {
  private let resources: URL
  private let store: AvatarAssetStore
  private let io = DispatchQueue(label: "si.feynest.avatar.scheme", qos: .userInitiated)
  private var active = Set<ObjectIdentifier>()
  init(resources: URL, store: AvatarAssetStore = .shared) { self.resources = resources; self.store = store; super.init() }

  private func resolve(_ request: URLRequest) throws -> (URL, String) {
    guard let url = request.url, url.scheme == "feynest-asset", request.httpMethod == "GET",
          url.query == nil, url.fragment == nil, url.user == nil, url.password == nil, url.port == nil,
          let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath.removingPercentEncoding,
          !path.contains("\\"), !path.contains("\0"),
          !path.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }) else {
      throw AvatarAssetError(message: "Invalid local avatar asset request.")
    }
    let name = URL(fileURLWithPath: path).lastPathComponent
    if url.host == "models" {
      guard path == "/\(name)" else { throw AvatarAssetError(message: "Invalid model asset path.") }
      return (try store.servingURL(filename: name), "model/gltf-binary")
    }
    guard url.host == "app" else { throw AvatarAssetError(message: "Unknown avatar resource host.") }
    let isAnimation = ["idle", "idle_b", "speaking_b", "listening", "working", "speaking", "confirming", "wave", "spin", "dance", "dance_2", "dance_3", "nod", "bow", "celebrate", "shrug", "think"].contains(URL(fileURLWithPath: name).deletingPathExtension().lastPathComponent)
      && path == "/animations/\(name)" && name.hasSuffix(".vrma")
    let isBuiltAsset = path == "/assets/\(name)" && (name.hasSuffix(".js") || name.hasSuffix(".css"))
      && name.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-_.".contains($0)) }
    guard path == "/index.html" || isAnimation || isBuiltAsset else { throw AvatarAssetError(message: "Avatar resource is not in the embedded runtime.") }
    // CocoaPods may flatten resource-bundle files. Resolve only a whitelisted
    // route, supporting both preserved folders and Copy Bundle Resources layout.
    let nested = resources.appendingPathComponent(String(path.dropFirst()))
    let flat = resources.appendingPathComponent(name)
    let file = FileManager.default.fileExists(atPath: nested.path) ? nested : flat
    guard FileManager.default.fileExists(atPath: file.path),
          file.resolvingSymlinksInPath().path.hasPrefix(resources.resolvingSymlinksInPath().path + "/") else {
      throw AvatarAssetError(message: "Embedded avatar resource is missing: \(name)")
    }
    let mime: String
    switch file.pathExtension {
    case "html": mime = "text/html"
    case "js": mime = "application/javascript"
    case "css": mime = "text/css"
    case "vrm": mime = "model/gltf-binary"
    default: mime = "application/octet-stream"
    }
    return (file, mime)
  }
  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    let id = ObjectIdentifier(urlSchemeTask)
    active.insert(id)
    io.async { [weak self] in
      guard let self else { return }
      do {
        let (file, mime) = try self.resolve(urlSchemeTask.request)
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard let url = urlSchemeTask.request.url,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": mime, "Content-Length": String(size), "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET", "Cross-Origin-Resource-Policy": "cross-origin",
                "Cache-Control": "no-store"
              ]) else { throw AvatarAssetError(message: "Cannot create local asset response.") }
        let accepted = DispatchQueue.main.sync { () -> Bool in
          guard self.active.contains(id) else { return false }
          urlSchemeTask.didReceive(response); return true
        }
        guard accepted else { return }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        while let chunk = try handle.read(upToCount: 256 * 1_024), !chunk.isEmpty {
          let sent = DispatchQueue.main.sync { () -> Bool in
            guard self.active.contains(id) else { return false }
            urlSchemeTask.didReceive(chunk); return true
          }
          if !sent { return }
        }
        DispatchQueue.main.async {
          if self.active.remove(id) != nil { urlSchemeTask.didFinish() }
        }
      } catch {
        DispatchQueue.main.async {
          if self.active.remove(id) != nil { urlSchemeTask.didFailWithError(error) }
        }
      }
    }
  }
  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    active.remove(ObjectIdentifier(urlSchemeTask))
  }
}
