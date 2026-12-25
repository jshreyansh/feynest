import Foundation

@main
struct AssetStoreCheck {
  static func require(_ value: Bool, _ message: String) throws { if !value { throw AvatarAssetError(message: message) } }
  static func main() async throws {
    let module = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let root = module.appendingPathComponent("test/.work/asset-check-\(UUID().uuidString)", isDirectory: true)
    let store = AvatarAssetStore(cacheRoot: root)
    for valid in ["https://raw.githubusercontent.com/a/b", "https://github.com/a/b", "https://objects.githubusercontent.com/a", "https://release-assets.githubusercontent.com/a", "https://feynest.si/a", "https://bucket.r2.dev/a"] {
      try require(AvatarAssetStore.allowedRemoteURL(URL(string: valid)!), "Approved host rejected: \(valid)")
    }
    for invalid in ["http://github.com/a", "https://github.com.evil.test/a", "https://evilgithub.com/a", "https://github.com:80/a", "https://user:pass@github.com/a", "file:///tmp/test.vrm", "https://r2.dev/a", "https://github.com/a#frag"] {
      try require(!AvatarAssetStore.allowedRemoteURL(URL(string: invalid)!), "Unapproved URL accepted: \(invalid)")
    }
    for slug in ["her", "her2", "him", "studio-her", "studio_man", "a", "a" + String(repeating: "0", count: 31)] {
      try require(AvatarAssetStore.validCompanion(slug), "Valid slug rejected: \(slug)")
      _ = try AvatarAssetStore.validate(companion: slug, sha256: String(repeating: "a", count: 64))
      try require(AvatarAssetStore.companionInFilename("\(slug)-abcdef123456.vrm") == slug, "Slug filename did not roundtrip")
    }
    for slug in ["", "Her", "../her", "her/../../", "her%2f", "her\\him", "hér", "_her", "a" + String(repeating: "0", count: 32), "her\n", "her\r"] {
      try require(!AvatarAssetStore.validCompanion(slug), "Unsafe slug accepted")
      try require(AvatarAssetStore.companionInFilename("\(slug)-abcdef123456.vrm") == nil, "Unsafe filename accepted")
    }
    print("PASS: bounded lowercase companion slugs and exact hash-suffix filename parsing")
    print("PASS: strict HTTPS/host/credentials/port policy")
    let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
    let hash = AvatarAssetStore.digest(data)
    let source = "https://github.com/jshreyansh/feynest/releases/download/companion-models-v1/her-minimal.vrm"
    let progress = Samples()
    async let first = store.prepare(companion: "her", url: source, sha256: hash, expectedBytes: data.count) { progress.add($0, index: 0) }
    async let second = store.prepare(companion: "her", url: source, sha256: hash, expectedBytes: data.count) { progress.add($0, index: 1) }
    let urls = try await [first, second]
    try require(urls[0] == urls[1], "Concurrent requests did not resolve to the same file")
    try require(store.isCached(companion: "her", sha256: hash), "Verified download is not cached")
    try require(progress.count(0) > 0 && progress.count(1) > 0, "Missing real download progress")
    try require(try AvatarAssetStore.digest(Data(contentsOf: urls[0])) == hash, "Atomic file digest mismatch")
    print("PASS: real URLSessionDownloadTask, concurrent waiters, byte progress, SHA-256 and committed cache")
    for slug in ["her2", "studio-her"] {
      let extra = root.appendingPathComponent("\(slug)-\(hash.prefix(12)).vrm")
      try data.write(to: extra, options: .atomic)
      try require(store.isCached(companion: slug, sha256: hash), "Generalized slug cache lookup failed")
      let served = try store.servingURL(filename: extra.lastPathComponent)
      try require(served.lastPathComponent == extra.lastPathComponent, "Generalized slug scheme resolution failed")
    }
    print("PASS: her2 and hyphenated companion files verify and resolve through scoped cache serving")
    // A corrupt existing file must not qualify as a cache hit.
    try Data("tampered".utf8).write(to: urls[0], options: .atomic)
    try require(!store.isCached(companion: "her", sha256: hash), "Corrupt cache was trusted")
    print("PASS: existing cached bytes are rehashed")
    let tinyURL = URL(string: "https://raw.githubusercontent.com/pixiv/three-vrm/release/LICENSE")!
    let (tiny, _) = try await URLSession(configuration: .ephemeral).data(from: tinyURL)
    do {
      _ = try await store.prepare(companion: "him", url: tinyURL.absoluteString, sha256: String(repeating: "0", count: 64), expectedBytes: tiny.count) { _ in }
      throw AvatarAssetError(message: "Bad SHA unexpectedly committed")
    } catch let error as AvatarAssetError {
      try require(error.message.contains("SHA-256"), "Expected digest error, got: \(error)")
    }
    try require(!store.isCached(companion: "him", sha256: String(repeating: "0", count: 64)), "Bad SHA file exists")
    print("PASS: real download with wrong digest rejected before commit")
    try await store.clearCache()
    try require(try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil).isEmpty, "clearCache left assets")
    print("PASS: clearCache removes the scoped cache")
    try FileManager.default.removeItem(at: root)

    // Regression: `/var/tmp` is a symlink to `/private/var/tmp` on macOS/iOS,
    // matching iPhone's `/var/mobile/...` vs `contentsOfDirectory`'s `/private/var/mobile/...`.
    let symlinkRoot = URL(fileURLWithPath: "/var/tmp/feynest-avatar-symlink-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: symlinkRoot, withIntermediateDirectories: true)
    let oldStale = symlinkRoot.appendingPathComponent("her-000000000000.vrm")
    try Data("old".utf8).write(to: oldStale, options: .atomic)
    let neighbor = symlinkRoot.appendingPathComponent("her-alt-000000000000.vrm")
    try Data("another companion".utf8).write(to: neighbor)
    let symlinkStore = AvatarAssetStore(cacheRoot: symlinkRoot)
    let kept = try await symlinkStore.prepare(companion: "her", url: source, sha256: hash, expectedBytes: data.count) { _ in }
    try require(FileManager.default.fileExists(atPath: kept.path), "Symlink cache deleted the newly downloaded file")
    try require(symlinkStore.isCached(companion: "her", sha256: hash), "Symlink cache isCached returned false")
    _ = try symlinkStore.servingURL(filename: kept.lastPathComponent)
    try require(!FileManager.default.fileExists(atPath: oldStale.path), "Old stale model was not pruned")
    try require(FileManager.default.fileExists(atPath: neighbor.path), "Pruning her deleted her-alt")
    try FileManager.default.removeItem(at: symlinkRoot)
    print("PASS: /var symlink cache preserves new download and prunes stale version")
  }
}
final class Samples: @unchecked Sendable {
  private let lock = NSLock()
  private var values = [0: [AvatarAssetStore.Progress](), 1: [AvatarAssetStore.Progress]()]
  func add(_ progress: AvatarAssetStore.Progress, index: Int) { lock.lock(); values[index, default: []].append(progress); lock.unlock() }
  func count(_ index: Int) -> Int { lock.lock(); defer { lock.unlock() }; return values[index]?.count ?? 0 }
}
