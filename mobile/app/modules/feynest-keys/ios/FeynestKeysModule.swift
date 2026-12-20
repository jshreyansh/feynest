import CryptoKit
import ExpoModulesCore
import Foundation
import LocalAuthentication
import Security

/// The phone's keys and the sealing for Feynest's relay, for the Expo app.
///
/// Carried over from the Swift app (mobile/ios: PhoneKeys.swift, Sealing.swift)
/// with the same keychain service and tags, so an iPhone that was paired with
/// the Swift app keeps its pairing after the update. Private keys never leave
/// this module: JavaScript gets public keys, signatures and sealed boxes, and
/// the key shared with the Mac stays here, by Mac id.
public class FeynestKeysModule: Module {
  private var sessions: [String: SymmetricKey] = [:]

  public func definition() -> ModuleDefinition {
    Name("FeynestKeys")

    // MARK: Identity

    /// This phone's id, to the relay and to the Mac alike: SHA-256 of the relay key's DER, base64url.
    Function("deviceId") { () -> String in
      Data(SHA256.hash(data: PhoneKeys.shared.relayKey.publicKey.derRepresentation)).base64URL
    }

    /// The relay key's public half, SPKI DER, base64url, for the hello.
    Function("relayPublicKey") { () -> String in
      PhoneKeys.shared.relayKey.publicKey.derRepresentation.base64URL
    }

    /// Signs a relay hello: raw r||s, base64url.
    Function("relaySign") { (message: String) throws -> String in
      try PhoneKeys.shared.relayKey.signature(for: Data(message.utf8)).rawRepresentation.base64URL
    }

    Function("agreePublicKey") { () throws -> String in
      try PhoneKeys.shared.agreePublicKey()
    }

    Function("faceIdPublicKey") { () throws -> String in
      try PhoneKeys.shared.faceIdPublicKey()
    }

    /// Asks for Face ID, then signs with the key that only works after it. Rejects if the person cancels.
    AsyncFunction("signWithFaceId") { (message: String, reason: String) async throws -> String in
      try await PhoneKeys.shared.signWithFaceId(message, reason: reason)
    }

    // MARK: Sealing

    /// Agrees the key with a paired Mac and keeps it here. Returns false if the Mac's key can't be read.
    Function("openSession") { (macId: String, macAgreeKey: String) -> Bool in
      guard let secret = try? PhoneKeys.shared.sharedSecret(withMac: macAgreeKey) else { return false }
      let deviceId = Data(SHA256.hash(data: PhoneKeys.shared.relayKey.publicKey.derRepresentation)).base64URL
      self.sessions[macId] = Sealing.sharedKey(secret: secret, macId: macId, deviceId: deviceId)
      return true
    }

    Function("closeSession") { (macId: String) in
      self.sessions[macId] = nil
    }

    /// Seals UTF-8 text for the Mac: { iv, ct } in base64, as electron/mobile-bridge/device-crypto.ts reads it.
    Function("seal") { (macId: String, plaintext: String) throws -> [String: String] in
      guard let key = self.sessions[macId] else { throw KeysError.noSession }
      let box = try AES.GCM.seal(Data(plaintext.utf8), using: key)
      return ["iv": Data(box.nonce).base64EncodedString(), "ct": (box.ciphertext + box.tag).base64EncodedString()]
    }

    /// Opens a box from the Mac; null if it wasn't sealed with this pairing's key.
    Function("open") { (macId: String, iv: String, ct: String) -> String? in
      guard let key = self.sessions[macId], let ivData = Data(base64Encoded: iv), let all = Data(base64Encoded: ct), all.count >= 16,
            let nonce = try? AES.GCM.Nonce(data: ivData),
            let sealed = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: all.dropLast(16), tag: all.suffix(16)),
            let plain = try? AES.GCM.open(sealed, using: key)
      else { return nil }
      return String(data: plain, encoding: .utf8)
    }

    /// HMAC-SHA256 with the pairing code, base64.
    Function("hmac") { (code: String, message: String) -> String in
      let mac = HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: SymmetricKey(data: Data(code.utf8)))
      return Data(mac).base64EncodedString()
    }

    // MARK: The paired Mac and command numbers

    /// The paired Mac as JSON, where the Swift app kept it too.
    Function("pairedMac") { () -> String? in
      Keychain.data("pairedMac").flatMap { String(data: $0, encoding: .utf8) }
    }

    Function("setPairedMac") { (json: String) in
      Keychain.set(Data(json.utf8), for: "pairedMac")
    }

    Function("clearPairedMac") {
      Keychain.remove("pairedMac")
    }

    /// The next command number for this Mac. The Mac drops any number it has seen, so it only goes up.
    Function("nextSeq") { (macId: String) -> Int in
      let key = "seq.\(macId)"
      let seq = UserDefaults.standard.integer(forKey: key) + 1
      UserDefaults.standard.set(seq, forKey: key)
      return seq
    }

    Function("resetSeq") { (macId: String) in
      UserDefaults.standard.set(0, forKey: "seq.\(macId)")
    }
  }
}

enum KeysError: LocalizedError {
  case badKey, noFaceId, noSession

  var errorDescription: String? {
    switch self {
    case .badKey: "Your Mac sent a key this phone can't read."
    case .noFaceId: "Face ID isn't set up on this phone."
    case .noSession: "Pair this phone with your Mac first."
    }
  }
}

extension Data {
  var base64URL: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}

/// This phone's keys. Two are made once and kept in the Secure Enclave: one to
/// agree a key with the Mac, and one that can only sign after Face ID. On the
/// simulator, which has no Secure Enclave, they are ordinary keychain keys. A
/// third, plain key signs the phone in to the relay.
final class PhoneKeys {
  static let shared = PhoneKeys()

  private let agreeTag = "com.feynest.mobile.agree"
  private let faceIdTag = "com.feynest.mobile.faceid"
  private let relayTag = "com.feynest.mobile.relay"

  lazy var relayKey: P256.Signing.PrivateKey = {
    if let data = Keychain.data(self.relayTag), let key = try? P256.Signing.PrivateKey(rawRepresentation: data) { return key }
    let key = P256.Signing.PrivateKey()
    Keychain.set(key.rawRepresentation, for: self.relayTag)
    return key
  }()

  func agreePublicKey() throws -> String {
    let key = SecureEnclave.isAvailable ? try enclaveAgreement().publicKey : try softwareAgreement().publicKey
    return key.x963Representation.base64EncodedString()
  }

  func sharedSecret(withMac macKey: String) throws -> SharedSecret {
    guard let data = Data(base64Encoded: macKey) else { throw KeysError.badKey }
    let mac = try P256.KeyAgreement.PublicKey(x963Representation: data)
    if SecureEnclave.isAvailable { return try enclaveAgreement().sharedSecretFromKeyAgreement(with: mac) }
    return try softwareAgreement().sharedSecretFromKeyAgreement(with: mac)
  }

  private func enclaveAgreement() throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
    if let data = Keychain.data(agreeTag) { return try .init(dataRepresentation: data) }
    let key = try SecureEnclave.P256.KeyAgreement.PrivateKey()
    Keychain.set(key.dataRepresentation, for: agreeTag)
    return key
  }

  private func softwareAgreement() throws -> P256.KeyAgreement.PrivateKey {
    if let data = Keychain.data(agreeTag) { return try .init(rawRepresentation: data) }
    let key = P256.KeyAgreement.PrivateKey()
    Keychain.set(key.rawRepresentation, for: agreeTag)
    return key
  }

  func faceIdPublicKey() throws -> String {
    if SecureEnclave.isAvailable { return try enclaveSigning(context: nil).publicKey.x963Representation.base64EncodedString() }
    return try softwareSigning().publicKey.x963Representation.base64EncodedString()
  }

  func signWithFaceId(_ message: String, reason: String) async throws -> String {
    let context = LAContext()
    context.localizedReason = reason
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else { throw KeysError.noFaceId }
    _ = try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
    let data = Data(message.utf8)
    if SecureEnclave.isAvailable {
      return try enclaveSigning(context: context).signature(for: data).derRepresentation.base64EncodedString()
    }
    return try softwareSigning().signature(for: data).derRepresentation.base64EncodedString()
  }

  private func enclaveSigning(context: LAContext?) throws -> SecureEnclave.P256.Signing.PrivateKey {
    if let data = Keychain.data(faceIdTag) { return try .init(dataRepresentation: data, authenticationContext: context) }
    var cfError: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &cfError) else {
      throw KeysError.noFaceId
    }
    let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access, authenticationContext: context)
    Keychain.set(key.dataRepresentation, for: faceIdTag)
    return key
  }

  private func softwareSigning() throws -> P256.Signing.PrivateKey {
    if let data = Keychain.data(faceIdTag) { return try .init(rawRepresentation: data) }
    let key = P256.Signing.PrivateKey()
    Keychain.set(key.rawRepresentation, for: faceIdTag)
    return key
  }
}

enum Sealing {
  /// HKDF-SHA256 over the ECDH secret, salted with both ids, as the Mac does.
  static func sharedKey(secret: SharedSecret, macId: String, deviceId: String) -> SymmetricKey {
    secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("\(macId)\n\(deviceId)".utf8), sharedInfo: Data("feynest-mobile-v1".utf8), outputByteCount: 32)
  }
}

/// The keychain, this device only, under the Swift app's service name.
enum Keychain {
  private static let service = "com.feynest.mobile"

  static func data(_ account: String) -> Data? {
    let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
    var out: AnyObject?
    return SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
  }

  static func set(_ data: Data, for account: String) {
    let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    SecItemDelete(base as CFDictionary)
    var add = base
    add[kSecValueData as String] = data
    add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(add as CFDictionary, nil)
  }

  static func remove(_ account: String) {
    SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account] as CFDictionary)
  }
}
