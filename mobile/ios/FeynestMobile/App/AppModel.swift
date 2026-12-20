import Foundation
import Observation
import Supabase

/// The app's state: who's signed in, which Macs this account has, and the link to the paired one.
@MainActor
@Observable
final class AppModel {
    enum Account: Equatable { case unknown, signedOut, signedIn(String) }

    private(set) var account: Account = .unknown
    private(set) var macs: [MacRow] = []
    private(set) var loadingMacs = false
    var problem: String?

    let link = MacLink()
    let voice = VoiceSession()

    var isConfigured: Bool { Backend.client != nil }

    func start() async {
        guard let client = Backend.client else { account = .signedOut; return }
        for await (_, session) in client.auth.authStateChanges {
            if let session, !session.isExpired {
                account = .signedIn(session.user.email ?? session.user.userMetadata["user_name"]?.stringValue ?? "GitHub")
                await link.connect()
            } else {
                account = .signedOut
            }
        }
    }

    func signIn() async {
        guard let client = Backend.client else { return }
        do {
            _ = try await client.auth.signInWithOAuth(provider: .github, redirectTo: Backend.redirect)
        } catch {
            if (error as NSError).code != 1 { problem = "Sign-in didn't finish. Try again." } // 1: the person closed the sheet
        }
    }

    func handle(_ url: URL) {
        Backend.client?.auth.handle(url)
    }

    func signOut() async {
        voice.end()
        await link.unpair()
        try? await Backend.client?.auth.signOut()
    }

    func loadMacs() async {
        guard let client = Backend.client else { return }
        loadingMacs = true
        defer { loadingMacs = false }
        do {
            macs = try await Relay.macs(client: client)
        } catch {
            problem = "Couldn't load your Macs. Pull to try again."
        }
    }
}
