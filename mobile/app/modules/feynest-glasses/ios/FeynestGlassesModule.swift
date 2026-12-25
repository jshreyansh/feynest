import ExpoModulesCore
import Foundation

public final class FeynestGlassesModule: Module {
  private func resolve(_ promise: Promise) -> FeynestGlassesCompletion {
    return { result, error in
      if let error { promise.reject("ERR_GLASSES", error.localizedDescription) }
      else { promise.resolve(result ?? [:]) }
    }
  }
  public func definition() -> ModuleDefinition {
    Name("FeynestGlasses")
    Events("onState", "onError", "onCaptureStage")
    OnCreate { DispatchQueue.main.async { FeynestGlassesBridge.shared.configureIfNeeded() } }
    OnStartObserving {
      DispatchQueue.main.async { [weak self] in
        FeynestGlassesBridge.shared.onState = { [weak self] state in self?.sendEvent("onState", state) }
        FeynestGlassesBridge.shared.onError = { [weak self] message in self?.sendEvent("onError", ["message": message]) }
        FeynestGlassesBridge.shared.onCaptureStage = { [weak self] stage in
          let value = ["joining", "transferring", "received", "idle"][min(max(stage.rawValue, 0), 3)]
          self?.sendEvent("onCaptureStage", ["stage": value])
        }
        FeynestGlassesBridge.shared.configureIfNeeded()
      }
    }
    OnStopObserving { DispatchQueue.main.async { FeynestGlassesBridge.shared.onState = nil; FeynestGlassesBridge.shared.onError = nil; FeynestGlassesBridge.shared.onCaptureStage = nil } }
    Function("isAvailable") { FeynestGlassesBridge.shared.getState()["available"] as? Bool ?? false }
    Function("getState") { FeynestGlassesBridge.shared.getState() }
    AsyncFunction("registerGlasses") { (promise: Promise) in FeynestGlassesBridge.shared.registerGlasses(self.resolve(promise)) }.runOnQueue(.main)
    AsyncFunction("unregisterGlasses") { (promise: Promise) in FeynestGlassesBridge.shared.unregisterGlasses(self.resolve(promise)) }.runOnQueue(.main)
    AsyncFunction("checkCameraPermission") { (promise: Promise) in FeynestGlassesBridge.shared.checkCameraPermission(self.resolve(promise)) }.runOnQueue(.main)
    AsyncFunction("requestCameraPermission") { (promise: Promise) in FeynestGlassesBridge.shared.requestCameraPermission(self.resolve(promise)) }.runOnQueue(.main)
    AsyncFunction("capturePhoto") { (width: Int, quality: Double, promise: Promise) in
      FeynestGlassesBridge.shared.capturePhoto(withMaxWidth: width, quality: quality, completion: self.resolve(promise))
    }.runOnQueue(.main)
    AsyncFunction("setKeepWarm") { (seconds: Double, promise: Promise) in
      FeynestGlassesBridge.shared.setKeepWarmForSeconds(seconds)
      promise.resolve(nil)
    }.runOnQueue(.main)
    AsyncFunction("startLiveVision") { (backgroundCodec: Bool, promise: Promise) in
      FeynestGlassesBridge.shared.startLiveVision(withBackgroundCodec: backgroundCodec, completion: self.resolve(promise))
    }.runOnQueue(.main)
    AsyncFunction("stopLiveVision") { (promise: Promise) in FeynestGlassesBridge.shared.stopLiveVision(self.resolve(promise)) }.runOnQueue(.main)
  }
}
