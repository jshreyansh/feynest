import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// This phone's keys. Two are made once and kept in the Secure Enclave:
/// one to agree a key with the Mac, and one that can only sign after Face ID,
/// which the Mac asks for before a risky allow. On the simulator, which has no
/// Secure Enclave, they are ordinary keys in the keychain. A third, plain
/// key signs the phone in to the relay.
final class PhoneKeys {
    static let shared = PhoneKeys()

    private let agreeTag = "com.feynest.mobile.agree"
    private let faceIdTag = "com.feynest.mobile.faceid"

    private let relayTag = "com.feynest.mobile.relay"

    /// The key this phone signs in to the Feynest relay with. Its id is the
    /// SHA-256 of the public key, so the relay and the Mac can both check it.
    lazy var relayKey: P256.Signing.PrivateKey = {
        if let data = Keychain.data(self.relayTag), let key = try? P256.Signing.PrivateKey(rawRepresentation: data) { return key }
        let key = P256.Signing.PrivateKey()
        Keychain.set(key.rawRepresentation, for: self.relayTag)
        return key
    }()

    /// This phone's id, to the relay and to the Mac alike.
    lazy var deviceId: String = Self.relayId(relayKey.publicKey)

    static func relayId(_ key: P256.Signing.PublicKey) -> String {
        Data(SHA256.hash(data: key.derRepresentation)).base64URL
    }

    // MARK: Key agreement

    func agreePublicKey() throws -> String {
        try agreementPublic().x963Representation.base64EncodedString()
    }

    func sharedSecret(withMac macKey: String) throws -> SharedSecret {
        guard let data = Data(base64Encoded: macKey) else { throw LinkError.badKey }
        let mac = try P256.KeyAgreement.PublicKey(x963Representation: data)
        if SecureEnclave.isAvailable {
            return try enclaveAgreement().sharedSecretFromKeyAgreement(with: mac)
        }
        return try softwareAgreement().sharedSecretFromKeyAgreement(with: mac)
    }

    private func agreementPublic() throws -> P256.KeyAgreement.PublicKey {
        SecureEnclave.isAvailable ? try enclaveAgreement().publicKey : try softwareAgreement().publicKey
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

    // MARK: Face ID signing

    func faceIdPublicKey() throws -> String {
        if SecureEnclave.isAvailable { return try enclaveSigning(context: nil).publicKey.x963Representation.base64EncodedString() }
        return try softwareSigning().publicKey.x963Representation.base64EncodedString()
    }

    /// Asks for Face ID, then signs. Throws if the person cancels.
    func signWithFaceId(_ message: String, reason: String) async throws -> String {
        let context = LAContext()
        context.localizedReason = reason
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            throw LinkError.noFaceId
        }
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
            throw LinkError.noFaceId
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

enum LinkError: LocalizedError {
    case badKey, noFaceId, notPaired, badRelay, pairing(String)

    var errorDescription: String? {
        switch self {
        case .badKey: "Your Mac sent a key this phone can't read."
        case .noFaceId: "Face ID isn't set up on this phone."
        case .notPaired: "Pair this phone with your Mac first."
        case .badRelay: "That pairing code points somewhere this app can't reach. Make a new one on your Mac."
        case .pairing(let why): why
        }
    }
}

/// A small wrapper over the keychain, this device only.
enum Keychain {
    private static let service = "com.feynest.mobile"

    static func data(_ account: String) -> Data? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        return SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
    }

    static func string(_ account: String) -> String? { data(account).flatMap { String(data: $0, encoding: .utf8) } }

    static func set(_ data: Data, for account: String) {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(base as CFDictionary)
        var add = base
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    static func set(_ string: String, for account: String) { set(Data(string.utf8), for: account) }

    static func remove(_ account: String) {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account] as CFDictionary)
    }
}
