import SwiftUI
import VisionKit

/// No account: open Feynest's Settings > Phone on your Mac and scan its QR code.
struct PairView: View {
    @Environment(AppModel.self) private var model
    @State private var scanning = false

    var body: some View {
        NavigationStack {
            Group {
                if let invite = model.invite {
                    PairConfirmContent(invite: invite)
                } else {
                    ScrollView {
                        VStack(spacing: 28) {
                            Image(systemName: "qrcode.viewfinder")
                                .font(.system(size: 64, weight: .light))
                                .foregroundStyle(.tint)
                                .padding(.top, 40)
                            VStack(spacing: 8) {
                                Text("Pair with your Mac")
                                    .font(.title2.bold())
                                Text("Talk to every manager in Feynest from here, with or without your glasses. No account needed.")
                                    .multilineTextAlignment(.center)
                                    .foregroundStyle(.secondary)
                            }
                            VStack(alignment: .leading, spacing: 14) {
                                Step(number: 1, text: "On your Mac, open Feynest, then Settings, then Phone.")
                                Step(number: 2, text: "Turn on Phone access and click Pair a phone.")
                                Step(number: 3, text: "Scan the QR code with this iPhone's camera, or tap Scan below.")
                            }
                            .padding(20)
                            .glassPanel()
                        }
                        .padding(.horizontal, 24)
                    }
                    .safeAreaInset(edge: .bottom) {
                        VStack(spacing: 10) {
                            Button {
                                scanning = true
                            } label: {
                                Label("Scan QR code", systemImage: "qrcode.viewfinder")
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                            }
                            .prominentButton()
                            .controlSize(.large)

                            Button("Paste pairing link", systemImage: "doc.on.clipboard", action: paste)
                                .quietButton()
                        }
                        .padding()
                    }
                }
            }
            .navigationTitle("Feynest")
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $scanning) {
                ScanSheet { text in
                    scanning = false
                    if let invite = PairInvite(text: text) { model.invite = invite } else { model.problem = "That isn't a Feynest pairing code." }
                }
            }
        }
    }

    private func paste() {
        guard let text = UIPasteboard.general.string, let invite = PairInvite(text: text) else {
            model.problem = "There's no Feynest pairing link to paste."
            return
        }
        model.invite = invite
    }
}

private struct Step: View {
    let number: Int
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(number)")
                .font(.footnote.weight(.semibold).monospacedDigit())
                .frame(width: 24, height: 24)
                .background(.tint.opacity(0.15), in: Circle())
            Text(text)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The Mac's name and the code to check against its screen, and one button.
struct PairConfirmContent: View {
    @Environment(AppModel.self) private var model
    let invite: PairInvite
    @State private var pairing = false
    @State private var failure: String?

    var body: some View {
        VStack(spacing: 24) {
            Spacer()
            Image(systemName: "laptopcomputer.and.iphone")
                .font(.system(size: 56, weight: .light))
                .foregroundStyle(.tint)
            VStack(spacing: 8) {
                Text("Pair with \(invite.macName)?")
                    .font(.title2.bold())
                    .multilineTextAlignment(.center)
                Text("Check that your Mac shows this code:")
                    .foregroundStyle(.secondary)
                Text(Sealing.normaliseCode(invite.code))
                    .font(.title.monospaced().weight(.medium))
                    .padding(.top, 4)
            }
            if let failure {
                Text(failure)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            }
            Spacer()
            VStack(spacing: 10) {
                Button(action: pair) {
                    Group {
                        if pairing { ProgressView() } else { Text("Pair") }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .prominentButton()
                .controlSize(.large)
                .disabled(pairing)

                Button("Cancel") { model.invite = nil }
                    .quietButton()
                    .disabled(pairing)
            }
        }
        .padding(24)
    }

    private func pair() {
        guard !pairing else { return }
        pairing = true
        failure = nil
        Task {
            do {
                try await model.pair(invite)
            } catch {
                failure = error.localizedDescription
            }
            pairing = false
        }
    }
}

/// Shown over the managers when the person scans another Mac's code.
struct PairConfirmSheet: View {
    let invite: PairInvite

    var body: some View {
        NavigationStack {
            PairConfirmContent(invite: invite)
                .navigationTitle("New pairing")
                .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
    }
}

/// The camera, looking only for a Feynest QR code.
struct ScanSheet: View {
    @Environment(\.dismiss) private var dismiss
    let found: (String) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if QRScanner.isAvailable {
                    QRScanner(onFound: found)
                        .ignoresSafeArea()
                } else {
                    ContentUnavailableView {
                        Label("Camera not available", systemImage: "camera")
                    } description: {
                        Text("Open the Camera app and point it at the QR code on your Mac instead. If Feynest can't use the camera, turn it on in Settings > Privacy > Camera.")
                    }
                }
            }
            .navigationTitle("Scan the code on your Mac")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }
                }
            }
        }
    }
}

/// VisionKit's live scanner, set to QR codes that are Feynest pairing links.
struct QRScanner: UIViewControllerRepresentable {
    let onFound: (String) -> Void

    @MainActor static var isAvailable: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onFound: onFound) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let onFound: (String) -> Void
        private var done = false

        init(onFound: @escaping (String) -> Void) { self.onFound = onFound }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !done else { return }
            for item in addedItems {
                if case .barcode(let barcode) = item, let text = barcode.payloadStringValue, text.hasPrefix("feynest://pair") {
                    done = true
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    onFound(text)
                    return
                }
            }
        }
    }
}
