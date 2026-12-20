import SwiftUI

/// Pick your Mac, type the code it shows in Settings > Phone, and you're in.
struct PairView: View {
    @Environment(AppModel.self) private var model
    @State private var chosen: MacRow?
    @State private var code = ""
    @State private var pairing = false
    @State private var failure: String?
    @FocusState private var codeFocused: Bool

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if model.macs.isEmpty && !model.loadingMacs {
                        ContentUnavailableView {
                            Label("No Mac yet", systemImage: "laptopcomputer")
                        } description: {
                            Text("On your Mac, open Feynest's Settings, then Phone, and turn it on. Then pull down here.")
                        }
                    }
                    ForEach(model.macs) { mac in
                        Button {
                            chosen = mac
                            codeFocused = true
                        } label: {
                            HStack {
                                Label(mac.name, systemImage: "laptopcomputer")
                                    .foregroundStyle(.primary)
                                Spacer()
                                if chosen == mac { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            }
                        }
                    }
                } header: {
                    Text("Your Macs")
                } footer: {
                    Text("Macs show here once Phone is on in Feynest on that Mac.")
                }

                if let chosen {
                    Section {
                        TextField("ABCD-2345", text: $code)
                            .font(.title2.monospaced())
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .focused($codeFocused)
                            .submitLabel(.go)
                            .onSubmit(pair)
                    } header: {
                        Text("Code on \(chosen.name)")
                    } footer: {
                        Text(failure ?? "It's on your Mac, under Settings > Phone > Pair a phone. It works once, for five minutes.")
                            .foregroundStyle(failure == nil ? Color.secondary : Color.red)
                    }
                }
            }
            .navigationTitle("Pair your Mac")
            .refreshable { await model.loadMacs() }
            .task { await model.loadMacs() }
            .safeAreaInset(edge: .bottom) {
                Button(action: pair) {
                    Group {
                        if pairing { ProgressView() } else { Text("Pair") }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .prominentButton()
                .controlSize(.large)
                .disabled(chosen == nil || Sealing.normaliseCode(code).count != 9 || pairing)
                .padding()
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                            Task { await model.signOut() }
                        }
                    } label: {
                        Image(systemName: "person.crop.circle")
                    }
                }
            }
        }
    }

    private func pair() {
        guard let chosen, !pairing else { return }
        pairing = true
        failure = nil
        Task {
            do {
                try await model.link.pair(with: chosen, code: code)
            } catch {
                failure = error.localizedDescription
            }
            pairing = false
        }
    }
}
