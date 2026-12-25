import Foundation
import CryptoKit

struct AvatarAssetError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

/// All mutable download/cache state lives on `queue`. Delegates never touch UIKit.
final class AvatarAssetStore: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  static let shared = AvatarAssetStore()
  static let maximumBytes: Int64 = 100 * 1_024 * 1_024
  struct Progress: Sendable { let fraction: Double; let loadedBytes: Int64; let totalBytes: Int64 }
  private struct Request {
    let companion: String
    let hash: String
    let url: URL
    let bytes: Int64
    var key: String { "\(companion):\(hash)" }
    var filename: String { "\(companion)-\(hash.prefix(12)).vrm" }
  }
  private final class Transfer {
    let request: Request
    let task: URLSessionDownloadTask
    var waiters: [CheckedContinuation<URL, Error>]
    var listeners: [(Progress) -> Void]
    init(_ request: Request, _ task: URLSessionDownloadTask,
         _ waiter: CheckedContinuation<URL, Error>, _ listener: @escaping (Progress) -> Void) {
      self.request = request; self.task = task; waiters = [waiter]; listeners = [listener]
    }
  }
  private let cacheRoot: URL?
  init(cacheRoot: URL? = nil) { self.cacheRoot = cacheRoot; super.init() }
  private var verificationMemo: [String: String] = [:]
  private var latestHashes: [String: String] = [:]
  private let queue = DispatchQueue(label: "si.feynest.avatar.assets", qos: .utility)
  private var transfers: [String: Transfer] = [:]
  private var taskKeys: [Int: String] = [:]
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 300
    config.urlCache = nil
    let delegates = OperationQueue()
    delegates.name = "si.feynest.avatar.download-delegate"
    delegates.maxConcurrentOperationCount = 1
    return URLSession(configuration: config, delegate: self, delegateQueue: delegates)
  }()

  static func validCompanion(_ value: String) -> Bool {
    let bytes = Array(value.utf8)
    guard (1...32).contains(bytes.count), let first = bytes.first, (97...122).contains(first) else { return false }
    return bytes.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 95 || $0 == 45 }
  }
  // Split at the fixed hash suffix: companion slugs may themselves contain '-'.
  static func companionInFilename(_ filename: String) -> String? {
    guard filename.hasSuffix(".vrm"), filename.count >= 18 else { return nil }
    let stem = String(filename.dropLast(4)), suffix = String(stem.suffix(13))
    let companion = String(stem.dropLast(13))
    guard suffix.first == "-", suffix.dropFirst().count == 12,
          suffix.dropFirst().allSatisfy({ "0123456789abcdef".contains($0) }),
          validCompanion(companion) else { return nil }
    return companion
  }
  static func validate(companion: String, sha256: String) throws -> String {
    guard validCompanion(companion) else { throw AvatarAssetError(message: "Invalid companion identifier.") }
    let hash = sha256.lowercased()
    guard hash.count == 64, hash.allSatisfy({ "0123456789abcdef".contains($0) }) else {
      throw AvatarAssetError(message: "The companion SHA-256 must contain 64 hexadecimal characters.")
    }
    return hash
  }
  static func allowedRemoteURL(_ url: URL) -> Bool {
    guard url.scheme?.lowercased() == "https", let host = url.host?.lowercased(),
          url.user == nil, url.password == nil, url.fragment == nil,
          url.port == nil || url.port == 443 else { return false }
    return ["raw.githubusercontent.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "feynest.si"].contains(host)
      || (host.hasSuffix(".r2.dev") && host != "r2.dev")
  }
  private func directory() throws -> URL {
    var root: URL
    if let cacheRoot { root = cacheRoot } else {
      let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      root = support.appendingPathComponent("FeynestAvatars", isDirectory: true)
    }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var values = URLResourceValues(); values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    return root
  }
  private func verifiedFile(companion: String, hash: String) throws -> URL? {
    let url = try directory().appendingPathComponent("\(companion)-\(hash.prefix(12)).vrm")
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey])
    guard values.isRegularFile == true, values.isSymbolicLink != true,
          let size = values.fileSize, size > 0, size <= Self.maximumBytes else { return nil }
    let key = "\(companion):\(hash)"
    let stamp = "\(size):\(values.contentModificationDate?.timeIntervalSince1970 ?? 0)"
    if verificationMemo[key] == stamp { return url }
    let data = try Data(contentsOf: url, options: .mappedIfSafe)
    guard Self.digest(data) == hash else { verificationMemo.removeValue(forKey: key); return nil }
    verificationMemo[key] = stamp; return url
  }
  static func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

  /// Sync bridge operation. Rehashes existing files rather than trusting a name.
  func cachedFile(companion: String, sha256: String) throws -> URL? {
    let hash = try Self.validate(companion: companion, sha256: sha256)
    return try queue.sync { try verifiedFile(companion: companion, hash: hash) }
  }
  func isCached(companion: String, sha256: String) -> Bool {
    guard let hash = try? Self.validate(companion: companion, sha256: sha256) else { return false }
    return queue.sync { (try? verifiedFile(companion: companion, hash: hash)) != nil }
  }

  func prepare(companion: String, url: String, sha256: String, expectedBytes: Int,
               progress: @escaping (Progress) -> Void) async throws -> URL {
    let hash = try Self.validate(companion: companion, sha256: sha256)
    guard let remote = URL(string: url), Self.allowedRemoteURL(remote) else {
      throw AvatarAssetError(message: "Companion assets require HTTPS on an approved host.")
    }
    guard expectedBytes > 0, expectedBytes <= Self.maximumBytes else {
      throw AvatarAssetError(message: "The companion's expected size must be between 1 byte and 100 MiB.")
    }
    let request = Request(companion: companion, hash: hash, url: remote, bytes: Int64(expectedBytes))
    return try await withCheckedThrowingContinuation { continuation in
      queue.async {
        do {
          self.latestHashes[companion] = hash
          if let cached = try self.verifiedFile(companion: companion, hash: hash) {
            let size = try cached.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            guard size == expectedBytes else { throw AvatarAssetError(message: "Cached model size differs from its manifest.") }
            progress(Progress(fraction: 1, loadedBytes: Int64(size), totalBytes: Int64(size)))
            continuation.resume(returning: cached); return
          }
          if let pending = self.transfers[request.key] {
            guard pending.request.bytes == request.bytes else { throw AvatarAssetError(message: "Conflicting sizes for the same model hash.") }
            pending.waiters.append(continuation); pending.listeners.append(progress); return
          }
          let task = self.session.downloadTask(with: remote)
          self.transfers[request.key] = Transfer(request, task, continuation, progress)
          self.taskKeys[task.taskIdentifier] = request.key
          progress(Progress(fraction: 0, loadedBytes: 0, totalBytes: request.bytes))
          task.resume()
        } catch { continuation.resume(throwing: error) }
      }
    }
  }
  private func finish(_ key: String, _ result: Result<URL, Error>) {
    guard let transfer = transfers.removeValue(forKey: key) else { return }
    taskKeys.removeValue(forKey: transfer.task.taskIdentifier)
    for continuation in transfer.waiters { continuation.resume(with: result) }
  }
  func clearCache() async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async {
        self.verificationMemo.removeAll()
        for (key, transfer) in Array(self.transfers) {
          transfer.task.cancel()
          self.finish(key, .failure(AvatarAssetError(message: "Companion cache was cleared.")))
        }
        do {
          let root = try self.directory()
          for file in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) {
            try FileManager.default.removeItem(at: file)
          }
          continuation.resume()
        } catch { continuation.resume(throwing: error) }
      }
    }
  }

  /// Scheme handler accepts only validated slug/hash cache filenames.
  func servingURL(filename: String) throws -> URL {
    guard Self.companionInFilename(filename) != nil else {
      throw AvatarAssetError(message: "Invalid cached companion filename.")
    }
    let root = try directory(), url = root.appendingPathComponent(filename)
    let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
    guard values.isRegularFile == true, values.isSymbolicLink != true,
          url.resolvingSymlinksInPath().deletingLastPathComponent() == root.resolvingSymlinksInPath() else {
      throw AvatarAssetError(message: "Cached model is unavailable.")
    }
    return url
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(request.url.map { Self.allowedRemoteURL($0) } == true ? request : nil)
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                  totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
    queue.async {
      guard let key = self.taskKeys[downloadTask.taskIdentifier], let transfer = self.transfers[key] else { return }
      if totalBytesWritten > transfer.request.bytes || totalBytesWritten > Self.maximumBytes {
        downloadTask.cancel(); self.finish(key, .failure(AvatarAssetError(message: "Model download exceeded its declared size."))); return
      }
      let value = Progress(fraction: min(1, Double(totalBytesWritten) / Double(transfer.request.bytes)),
                           loadedBytes: totalBytesWritten, totalBytes: transfer.request.bytes)
      for listener in transfer.listeners { listener(value) }
    }
  }
  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    // URLSession removes location after this delegate returns. Commit synchronously
    // on the asset queue before returning, never on the main/UI queue.
    queue.sync {
      guard let key = taskKeys[downloadTask.taskIdentifier], let transfer = transfers[key] else { return }
      do {
        guard latestHashes[transfer.request.companion] == transfer.request.hash else {
          throw AvatarAssetError(message: "Model download was superseded by a newer version.")
        }
        guard let response = downloadTask.response as? HTTPURLResponse, response.statusCode == 200,
              let finalURL = response.url, Self.allowedRemoteURL(finalURL) else {
          throw AvatarAssetError(message: "Model server did not return an approved HTTPS 200 response.")
        }
        let size = try location.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard Int64(size) == transfer.request.bytes else { throw AvatarAssetError(message: "Model download size did not match its manifest.") }
        let data = try Data(contentsOf: location, options: .mappedIfSafe)
        guard Self.digest(data) == transfer.request.hash else { throw AvatarAssetError(message: "Model SHA-256 verification failed.") }
        let root = try directory()
        var destination = root.appendingPathComponent(transfer.request.filename)
        verificationMemo.removeAll()
        try data.write(to: destination, options: .atomic)
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try destination.setResourceValues(values)
        // Prune only after verified atomic replacement succeeds; compare filenames,
        // not URLs, because on iPhone `applicationSupportDirectory` uses `/var/...`
        // while `contentsOfDirectory` returns `/private/var/...`.
        let keep = destination.lastPathComponent
        let entries = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        for stale in entries
          where Self.companionInFilename(stale.lastPathComponent) == transfer.request.companion
            && stale.pathExtension == "vrm" && stale.lastPathComponent != keep {
          try? FileManager.default.removeItem(at: stale)
        }
        finish(key, .success(destination))
      } catch { finish(key, .failure(error)) }
    }
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error else { return }
    queue.async { if let key = self.taskKeys[task.taskIdentifier] { self.finish(key, .failure(error)) } }
  }
}
