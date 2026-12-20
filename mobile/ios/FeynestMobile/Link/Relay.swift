import Foundation
import Supabase

/// The Supabase client, built from the URL and anon key in Info.plist
/// (set in Config/Secrets.xcconfig, which stays out of git).
enum Backend {
    static let client: SupabaseClient? = {
        guard let url = Bundle.main.object(forInfoDictionaryKey: "FeynestSupabaseURL") as? String,
              let key = Bundle.main.object(forInfoDictionaryKey: "FeynestSupabaseAnonKey") as? String,
              let parsed = URL(string: url), !key.isEmpty, parsed.host != nil
        else { return nil }
        return SupabaseClient(supabaseURL: parsed, supabaseKey: key)
    }()

    static let redirect = URL(string: "feynest://auth/callback")!
}

/// A Mac this account has turned the phone link on for.
struct MacRow: Decodable, Identifiable, Hashable {
    var macId: String
    var name: String
    var updatedAt: String?
    var id: String { macId }

    enum CodingKeys: String, CodingKey { case macId = "mac_id", name, updatedAt = "updated_at" }
}

/// One private broadcast channel per Mac: the phone sends on "to_mac" and
/// listens on "to_phone". Only this account can join it, and everything after
/// pairing is sealed anyway.
final class Relay {
    private let client: SupabaseClient
    private let macId: String
    private var channel: RealtimeChannelV2?
    private var listener: Task<Void, Never>?

    init(client: SupabaseClient, macId: String) {
        self.client = client
        self.macId = macId
    }

    func start(onWire: @escaping @Sendable (MobileWire) -> Void) async throws {
        await stop()
        let channel = client.channel(MobileProtocol.macTopic(macId)) {
            $0.isPrivate = true
            $0.broadcast.receiveOwnBroadcasts = false
        }
        let stream = channel.broadcastStream(event: "to_phone")
        listener = Task {
            for await message in stream {
                // The stream hands over the whole broadcast; the wire is its payload.
                let body: AnyJSON = message["payload"] ?? .object(message)
                guard let data = try? JSONEncoder().encode(body),
                      let wire = try? JSONDecoder().decode(MobileWire.self, from: data) else { continue }
                onWire(wire)
            }
        }
        try await channel.subscribeWithError()
        self.channel = channel
    }

    func send(_ wire: MobileWire) async throws {
        guard let channel else { throw LinkError.notPaired }
        try await channel.broadcast(event: "to_mac", message: wire)
    }

    func stop() async {
        listener?.cancel()
        listener = nil
        if let channel { await client.removeChannel(channel) }
        channel = nil
    }

    static func macs(client: SupabaseClient) async throws -> [MacRow] {
        try await client.from("mobile_macs").select("mac_id,name,updated_at").order("updated_at", ascending: false).execute().value
    }
}
