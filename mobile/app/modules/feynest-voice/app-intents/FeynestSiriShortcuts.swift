import AppIntents
import Foundation

/// App Intents entry point compiled directly into the main Feynest app target so Xcode's
/// `appintentsmetadataprocessor` exports `.appintents` metadata for Siri & Shortcuts.
@available(iOS 16.0, *)
struct StartFeynestVoiceCallIntent: ForegroundContinuableIntent {
  static var title: LocalizedStringResource = "Talk to Feynest"
  static var description = IntentDescription("Start a hands-free voice call with your Feynest companion.")
  static var openAppWhenRun: Bool = false

  @MainActor
  func perform() async throws -> some IntentResult {
    let probe = NSMutableDictionary()
    NotificationCenter.default.post(
      name: Notification.Name("si.feynest.siri.startCall"),
      object: nil,
      userInfo: ["probe": probe]
    )
    if (probe["handled"] as? Bool) == true {
      return .result()
    }
    try await requestToContinueInForeground()
    return .result()
  }
}

@available(iOS 16.0, *)
struct FeynestAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartFeynestVoiceCallIntent(),
      phrases: [
        "Talk to \(.applicationName)",
        "Ask \(.applicationName)",
        "Wake \(.applicationName)",
        "Chat with \(.applicationName)",
        "Open voice in \(.applicationName)",
      ],
      shortTitle: "Talk to Feynest",
      systemImageName: "waveform.circle.fill"
    )
  }
}
