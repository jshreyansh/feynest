import CryptoKit
import Foundation

/// The phone's half of electron/mobile-bridge/device-crypto.ts.
enum Sealing {
    /// HKDF-SHA256 over the ECDH secret, salted with both ids, as the Mac does.
    static func sharedKey(secret: SharedSecret, macId: String, deviceId: String) -> SymmetricKey {
        secret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data("\(macId)\n\(deviceId)".utf8),
            sharedInfo: Data("feynest-mobile-v1".utf8),
            outputByteCount: 32
        )
    }

    static func seal(_ plaintext: Data, key: SymmetricKey) throws -> SealedBox {
        let box = try AES.GCM.seal(plaintext, using: key)
        return SealedBox(iv: Data(box.nonce).base64EncodedString(), ct: (box.ciphertext + box.tag).base64EncodedString())
    }

    static func open(_ box: SealedBox, key: SymmetricKey) -> Data? {
        guard let iv = Data(base64Encoded: box.iv), let all = Data(base64Encoded: box.ct), all.count >= 16,
              let nonce = try? AES.GCM.Nonce(data: iv),
              let sealed = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: all.dropLast(16), tag: all.suffix(16))
        else { return nil }
        return try? AES.GCM.open(sealed, using: key)
    }

    static func hmac(code: String, message: String) -> String {
        let mac = HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: SymmetricKey(data: Data(code.utf8)))
        return Data(mac).base64EncodedString()
    }

    /// The code as the Mac shows it: upper case, "ABCD-2345".
    static func normaliseCode(_ code: String) -> String {
        let flat = code.uppercased().filter { $0.isLetter || $0.isNumber }
        guard flat.count == 8 else { return flat }
        return "\(flat.prefix(4))-\(flat.suffix(4))"
    }
}
