import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var confirmUnpair = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Mac") {
                    LabeledContent("Paired with", value: model.link.paired?.macName ?? "None")
                    LabeledContent("Status") { ConnectionDot(connection: model.link.connection, macName: statusWord) }
                    Button("Unpair this phone", role: .destructive) { confirmUnpair = true }
                }

                Section {
                    Label("Tap the waveform in any chat to talk. Replies are read out, and it listens again.", systemImage: "waveform")
                    Label("Swipe right on a manager to start talking straight away.", systemImage: "hand.draw")
                } header: {
                    Text("Voice")
                } footer: {
                    Text("Voice uses Apple's own speech recognition and voices for now, so it costs nothing. A more natural live voice comes next.")
                }

                Section {
                    Label {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Ray-Ban Meta")
                            Text("Coming next: Hey Meta and walk mode. Today, connect the glasses to this iPhone over Bluetooth and voice mode uses their mic and speakers.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    } icon: {
                        Image(systemName: "eyeglasses")
                    }
                } header: {
                    Text("Glasses")
                }

                Section("Safety") {
                    Label("Allow is always once. Always-allow is set on your Mac only.", systemImage: "hand.raised")
                    Label("By voice, I read the request back and only \"confirm\" allows it.", systemImage: "quote.bubble")
                    Label("Deletes, pushes to main, deploys, payments, messages and secrets need Face ID.", systemImage: "faceid")
                    Label("Secret questions are answered on your Mac.", systemImage: "lock")
                    Label("Chats are sealed end to end between this phone and your Mac.", systemImage: "lock.shield")
                }
                .font(.subheadline)

                Section("Account") {
                    Button("Sign out", role: .destructive) {
                        dismiss()
                        Task { await model.signOut() }
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
            .confirmationDialog("Unpair this phone?", isPresented: $confirmUnpair, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) {
                    dismiss()
                    Task { await model.link.unpair() }
                }
            } message: {
                Text("You'll need a new code from your Mac to pair again. To stop your Mac trusting this phone too, remove it in Feynest's Settings > Phone.")
            }
        }
        .presentationDetents([.large])
    }

    private var statusWord: String {
        switch model.link.connection {
        case .live: "Connected"
        case .connecting: "Connecting"
        case .failed: "Not connected"
        case .idle: "Not connected"
        }
    }
}
