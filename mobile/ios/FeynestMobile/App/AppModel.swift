import Foundation
import Observation

/// The app's state: the link to the paired Mac, voice, and a pairing link the
/// person just opened (from the iPhone camera or the in-app scanner).
@MainActor
@Observable
final class AppModel {
    /// A Mac's pairing QR code, scanned and waiting for the person to tap Pair.
    var invite: PairInvite?
    var problem: String?

    let link = MacLink()
    let voice = VoiceSession()

    func start() async {
        AppDelegate.onPushToken = { [weak self] token in self?.link.setPushToken(token) }
        if let token = AppDelegate.lastToken { link.setPushToken(token) }
        await link.connect()
        if link.paired != nil { await AppDelegate.askForPush() }
    }

    /// feynest://pair links: the iPhone camera opens them, and so does the in-app scanner.
    func handle(_ url: URL) {
        if let invite = PairInvite(url: url) {
            self.invite = invite
        } else if url.scheme == "feynest" {
            problem = "That link isn't a Feynest pairing code. Make a new one on your Mac."
        }
    }

    func pair(_ invite: PairInvite) async throws {
        voice.end()
        try await link.pair(with: invite)
        self.invite = nil
        // Ask once paired, when it's clear what the alerts are for.
        await AppDelegate.askForPush()
    }
}
