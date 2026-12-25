import ExpoModulesCore
import UIKit

public final class FeynestGlassesAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    FeynestGlassesBridge.shared.configureIfNeeded()
    return true
  }
  public func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
    // Bridge checks metaWearablesAction before touching DAT or claiming the URL.
    FeynestGlassesBridge.shared.handleIncomingURL(url)
  }
}
