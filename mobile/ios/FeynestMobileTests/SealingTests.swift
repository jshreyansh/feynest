import CryptoKit
import XCTest
@testable import FeynestMobile

/// The vector comes from the Mac's own crypto (electron/mobile-bridge/device-crypto.ts),
/// so these prove the phone and the Mac can read each other.
final class SealingTests: XCTestCase {
    let macId = "mac-vector-0001"
    let deviceId = "device-vector-0001"
    let macAgreeKey = "BELKIw3/PGkcy8oDeIIysMr6AiuK0KTLZypQbMExkPwn1ckHS3b5f9fGHaH25CzNaq36qAD/YYS3bK1Nwd+CbNY="
    let phonePrivate = "CvlHjXh+LwfqTaCY2elFhC13v2BkI1Qbek7Ujmy62io="
    let box = SealedBox(iv: "zT81Kis+VyH8/BBV", ct: "X+CeQ6XzWcURbw1GzDMFZPx3bDvS6WkuN0MCmK4GW/ARznUX90QmWo4mdMHfMqYk/Ti8pE8efCDMKPaRd2ZJXYZDsg==")

    private func key() throws -> SymmetricKey {
        let phone = try P256.KeyAgreement.PrivateKey(rawRepresentation: Data(base64Encoded: phonePrivate)!)
        let mac = try P256.KeyAgreement.PublicKey(x963Representation: Data(base64Encoded: macAgreeKey)!)
        return Sealing.sharedKey(secret: try phone.sharedSecretFromKeyAgreement(with: mac), macId: macId, deviceId: deviceId)
    }

    func testOpensWhatTheMacSealed() throws {
        let plain = try XCTUnwrap(Sealing.open(box, key: try key()))
        XCTAssertEqual(String(data: plain, encoding: .utf8), #"{"type":"hello","macName":"Studio Mac","version":1}"#)
    }

    func testDecodesTheMacsEvent() throws {
        let plain = try XCTUnwrap(Sealing.open(box, key: try key()))
        guard case .hello(let name) = try JSONDecoder().decode(MobileEvent.self, from: plain) else { return XCTFail("not hello") }
        XCTAssertEqual(name, "Studio Mac")
    }

    func testRoundTrip() throws {
        let k = try key()
        let sealed = try Sealing.seal(Data("allow once".utf8), key: k)
        XCTAssertEqual(Sealing.open(sealed, key: k), Data("allow once".utf8))
    }

    func testTamperedBoxDoesNotOpen() throws {
        var ct = Data(base64Encoded: box.ct)!
        ct[0] ^= 0x01
        XCTAssertNil(Sealing.open(SealedBox(iv: box.iv, ct: ct.base64EncodedString()), key: try key()))
    }

    func testPairingHmacMatchesTheMac() {
        let message = "feynest-pair-v1\nmac-vector-0001\ndevice-vector-0001\nAGREE\nFACE"
        XCTAssertEqual(message, MobileProtocol.pairingTranscript(macId: macId, deviceId: deviceId, agreeKey: "AGREE", faceIdKey: "FACE"))
        XCTAssertEqual(Sealing.hmac(code: "ABCD-2345", message: message), "epyOe167JHvdbIA7rcYbkAL6c8Q4HdjiHxbKXzFT+AY=")
    }

    func testCodeIsNormalised() {
        XCTAssertEqual(Sealing.normaliseCode("abcd2345"), "ABCD-2345")
        XCTAssertEqual(Sealing.normaliseCode(" abcd - 2345 "), "ABCD-2345")
    }

    func testCommandEncodesAsTheMacExpects() throws {
        let cmd = MobileCommand.answerApproval(terminalId: "t1", requestId: "r1", decision: "allow_once", via: .voice, voiceToken: "tok", transcript: "confirm")
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(cmd)) as? [String: Any]
        XCTAssertEqual(json?["type"] as? String, "answer_approval")
        XCTAssertEqual(json?["via"] as? String, "voice")
        XCTAssertEqual(json?["voiceToken"] as? String, "tok")
        XCTAssertNil(json?["faceIdSignature"])
    }

    @MainActor func testVoiceWordsAndPicks() {
        XCTAssertTrue(VoiceSession.words("Confirm.").contains("confirm"))
        XCTAssertTrue(VoiceSession.words("no, don't").contains { VoiceSession.noWords.contains($0) })
        XCTAssertEqual(VoiceSession.pick("the second one", from: ["Ship", "Wait"]), "Wait")
        XCTAssertEqual(VoiceSession.pick("let's ship it", from: ["Ship", "Wait"]), "Ship")
        XCTAssertNil(VoiceSession.pick("hmm", from: ["Ship", "Wait"]))
    }

    func testReadsTheMacsPairingLink() throws {
        // Made by pairInviteLink on the Mac.
        let link = "feynest://pair?v=1&m=mac-1&n=Studio+Mac&c=ABCD-2345&t=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx&u=https%3A%2F%2Fabc.supabase.co&k=sb_publishable_test"
        let invite = try XCTUnwrap(PairInvite(text: link))
        XCTAssertEqual(invite.macId, "mac-1")
        XCTAssertEqual(invite.macName, "Studio Mac")
        XCTAssertEqual(invite.code, "ABCD-2345")
        XCTAssertEqual(invite.relay, RelayConfig(url: "https://abc.supabase.co", key: "sb_publishable_test"))
        XCTAssertEqual(MobileProtocol.macTopic(invite.relaySecret), "feynest:r:" + String(repeating: "x", count: 43))
        XCTAssertNil(PairInvite(text: link.replacingOccurrences(of: "https%3A", with: "http%3A")))
        XCTAssertNil(PairInvite(text: "https://example.com/pair?m=mac-1"))
    }
}
