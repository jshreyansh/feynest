import ExpoModulesCore
import UIKit

/// Starts PushKit VoIP registration at launch (so cold-wake VoIP pushes never miss
/// Apple's synchronous CallKit window) and handles Siri INStartCallIntent launches.
public final class FeynestVoiceAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    CallKitBridge.shared.start()
    return true
  }

  public func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    return CallKitBridge.shared.handleUserActivity(userActivity)
  }
}
