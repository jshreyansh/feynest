import ExpoModulesCore

public final class FeynestAvatarModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FeynestAvatar")
    Function("setAudioLevel") { (level: Double) in FeynestAvatarView.setAudioLevel(level) }
    Function("setVisemes") { (aa: Double, ih: Double, ou: Double, ee: Double, oh: Double) in FeynestAvatarView.setVisemes([aa, ih, ou, ee, oh]) }
    Function("triggerGesture") { (gesture: String) in FeynestAvatarView.triggerGesture(gesture) }
    Function("isCached") { (companion: String, sha256: String) -> Bool in
      AvatarAssetStore.shared.isCached(companion: companion, sha256: sha256)
    }
    AsyncFunction("clearCache") { () async throws in try await AvatarAssetStore.shared.clearCache() }
    View(FeynestAvatarView.self) {
      Events("onStatus")
      Prop("companion") { (view: FeynestAvatarView, value: String) in view.companion = value }
      Prop("framing") { (view: FeynestAvatarView, value: String) in view.framing = value }
      Prop("state") { (view: FeynestAvatarView, value: String) in view.state = value }
      Prop("modelUrl") { (view: FeynestAvatarView, value: String) in view.modelUrl = value }
      Prop("modelSha256") { (view: FeynestAvatarView, value: String) in view.modelSha256 = value }
      Prop("modelBytes") { (view: FeynestAvatarView, value: Int) in view.modelBytes = value }
      Prop("paused") { (view: FeynestAvatarView, value: Bool) in view.paused = value }
    }
  }
}
