import Foundation
import Supabase

/// One client per relay project. No sign-in: the relay is used only for
/// broadcast, with the project's public key.
@MainActor
enum RelayClients {
    private static var cache: [RelayConfig: SupabaseClient] = [:]

    static func client(for config: RelayConfig) throws -> SupabaseClient {
        if let client = cache[config] { return client }
        guard let url = URL(string: config.url), url.scheme == "https", url.host != nil, !config.key.isEmpty else { throw LinkError.badRelay }
        let client = SupabaseClient(supabaseURL: url, supabaseKey: config.key)
        cache[config] = client
        return client
    }
}

/// The Mac's broadcast channel, named by its relay secret: the phone sends on
/// "to_mac" and listens on "to_phone". Everything after pairing is sealed, so
/// the relay only carries locked boxes.
final class Relay {
    private let client: SupabaseClient
    private let topic: String
    private var channel: RealtimeChannelV2?
    private var listener: Task<Void, Never>?

    init(client: SupabaseClient, relaySecret: String) {
        self.client = client
        self.topic = MobileProtocol.macTopic(relaySecret)
    }

    func start(onWire: @escaping @Sendable (MobileWire) -> Void) async throws {
        await stop()
        let channel = client.channel(topic) {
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
}
