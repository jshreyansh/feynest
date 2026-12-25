import SwiftUI

/// Status, caption and call controls. Home lays this over its own character; LiveVoiceCallView brings one along.
struct VoiceControls:View {
 @EnvironmentObject var store:WatchSessionStore
 var close:()->Void

 private var companion:WatchSnapshotV1.Companion {store.snapshot.companion}
 private var phaseTitle:String {
  if !store.reachable {return "iPhone needed"}
  if companion.live {
   switch companion.phase.lowercased() {
    case "connecting": return "Connecting…"
    case "listening": return companion.muted ? "Muted" : "Listening"
    case "thinking": return "Thinking…"
    case "speaking": return "Speaking"
    case "confirming": return "Confirming"
    default: return companion.muted ? "Muted" : "Live"
   }
  }
  if !store.pending.isEmpty {return "Starting…"}
  return "Tap mic to talk"
 }
 private var commandNotice:String? {
  guard let notice=store.notice,!notice.isEmpty,!["Sent to iPhone","Sending…","Loaded"].contains(notice) else {return nil}
  return notice
 }
 private var detailText:String {
  if !store.reachable {return "Open Feynest on iPhone"}
  if let notice=companion.notice,!notice.isEmpty {return notice}
  // Out of a call, a refused command matters more than the last call's words.
  if !companion.live,let commandNotice {return commandNotice}
  if !companion.caption.isEmpty {return companion.caption}
  return commandNotice ?? (companion.live ? "Listening on iPhone" : "Uses iPhone mic & speaker")
 }

 var body:some View {
  VStack(spacing:0){
   Spacer(minLength:0)
   if store.snapshot.counts.needsYou>0 {
    NavigationLink {NeedsYouTriageView()} label: {
     Text(WatchTheme.needsYouLabel(store.snapshot.counts.needsYou)).font(.system(size:11,weight:.semibold)).foregroundStyle(.white)
      .padding(.horizontal,10).padding(.vertical,4).watchGlassCapsule(WatchTheme.needsYou).contentShape(Capsule())
    }.buttonStyle(.plain).padding(.bottom,4)
   }
   Text(phaseTitle).font(.system(size:14,weight:.semibold)).foregroundStyle(.white).lineLimit(1)
   Text(detailText).font(.system(size:12)).foregroundStyle(WatchTheme.secondary)
    .multilineTextAlignment(.center).lineLimit(2).padding(.horizontal,4).padding(.top,1)
    .accessibilityAddTraits(.updatesFrequently)
   HStack {
    Group {if companion.live {
     WatchOrbButton(symbol:companion.muted ? "mic.slash.fill" : "mic.fill",label:companion.muted ? "Unmute" : "Mute",tint:companion.muted ? WatchTheme.needsYou : nil){
      store.command("voice_mute")
     }
    } else {
     WatchOrbButton(symbol:"mic.fill",label:"Start voice"){store.command("voice_talk")}
    }}.disabled(!store.reachable || !store.pending.isEmpty)
    Spacer()
    WatchOrbButton(symbol:"phone.down.fill",label:"End call",tint:WatchTheme.crimson){
     // Also covers a call that is still starting, so it can't begin after this closes.
     if companion.live || !store.pending.isEmpty {store.command("voice_end")}
     close()
    }
   }.padding(.top,4).watchDock()
  }
  .frame(maxWidth:.infinity,maxHeight:.infinity)
  .ignoresSafeArea(edges:.bottom)
  .onAppear {if store.reachable && !companion.live {store.command("voice_talk")}}
 }
}

struct LiveVoiceCallView:View {
 @EnvironmentObject var store:WatchSessionStore
 @Environment(\.dismiss) private var dismiss
 var body:some View {
  NavigationStack {
   VoiceControls(close:{dismiss()})
    .background {
     GeometryReader {g in
      WatchTheme.atmosphere
      let height=g.size.height*0.71
      CompanionBust(avatar:store.snapshot.companion.avatar ?? "her",height:height,live:store.snapshot.companion.live)
       .position(x:g.size.width/2+(store.snapshot.companion.avatar == "orb" ? 0 : height*0.02),y:height/2+4)
     }.ignoresSafeArea()
    }
    .watchAtmosphere()
  }.tint(WatchTheme.sheetTint)
 }
}

struct CompanionRemoteView:View {var body:some View {LiveVoiceCallView()}}
