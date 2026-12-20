import SwiftUI

@main
struct FeynestMobileApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .onOpenURL { model.handle($0) }
                .task { await model.start() }
        }
        .onChange(of: scenePhase) { _, phase in
            Task {
                switch phase {
                case .active: await model.link.connect()
                // Voice mode keeps the link open in the background; otherwise let it go.
                case .background where !model.voice.isOn: await model.link.disconnect()
                default: break
                }
            }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if !model.isConfigured {
                NotSetUpView()
            } else {
                switch model.account {
                case .unknown: ProgressView()
                case .signedOut: SignInView()
                case .signedIn:
                    if model.link.paired == nil { PairView() } else { ManagersView() }
                }
            }
        }
        .overlay(alignment: .top) { NoticeBanner() }
        .animation(.smooth, value: model.account)
        .animation(.smooth, value: model.link.paired)
    }
}

/// A short line from the Mac or the app, at the top, that goes away by itself.
struct NoticeBanner: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let text = model.link.notice ?? model.problem ?? model.voice.problem
        if let text {
            Label(text, systemImage: "exclamationmark.circle")
                .font(.subheadline.weight(.medium))
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .glassCapsule()
                .padding(.horizontal)
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: text) {
                    try? await Task.sleep(for: .seconds(4))
                    model.link.notice = nil
                    model.problem = nil
                    model.voice.problem = nil
                }
                .onTapGesture {
                    model.link.notice = nil
                    model.problem = nil
                    model.voice.problem = nil
                }
        }
    }
}
