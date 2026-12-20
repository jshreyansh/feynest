import SwiftUI
import UserNotifications

/// Apple push: the relay wakes the phone with a short, fixed line ("A manager
/// needs your yes") when the Mac has something for it. The words of a message
/// never go through Apple.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// Set by the app model; gets the push address as hex.
    @MainActor static var onPushToken: ((String) -> Void)?
    @MainActor static var lastToken: String?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in
            AppDelegate.lastToken = hex
            AppDelegate.onPushToken?(hex)
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    /// While the app is open it's already connected, so a push would only repeat what's on screen.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        []
    }

    @MainActor static func askForPush() async {
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        if granted { UIApplication.shared.registerForRemoteNotifications() }
    }
}

@main
struct FeynestMobileApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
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
        @Bindable var model = model
        Group {
            if model.link.paired == nil { PairView() } else { ManagersView() }
        }
        // Scanning a Mac's code while already paired asks before switching.
        .sheet(item: model.link.paired == nil ? .constant(nil) : $model.invite) { invite in
            PairConfirmSheet(invite: invite)
        }
        .overlay(alignment: .top) { NoticeBanner() }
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
