import SwiftUI
import UIKit

struct CompanionStage:View {
 var avatar:String;var animated=true
 @Environment(\.isLuminanceReduced) private var dimmed
 @Environment(\.accessibilityReduceMotion) private var reduced
 private var frozen:Bool {dimmed || reduced || !animated}
 /// arm64_32-safe frame selection: never convert epoch-scale seconds directly to 32-bit Int.
 static func frameIndex(at time:Double,fps:Double=12,count:Int=24)->Int {
  guard time.isFinite,fps>0,count>0 else {return 0}
  let period=Double(count)/fps
  var phase=time.truncatingRemainder(dividingBy:period)
  if phase<0 {phase+=period}
  return min(count-1,max(0,Int(floor(phase*fps))))
 }
 var body:some View {
  if frozen {
   stage(at:0)
  } else {
   TimelineView(.periodic(from:.now,by:avatar == "orb" ? 1.0/60.0 : 1.0/12.0)){context in
    stage(at:context.date.timeIntervalSinceReferenceDate)
   }
  }
 }
 @ViewBuilder private func stage(at time:Double)->some View {
  if avatar == "orb" {silverOrb(time)} else {portrait(time)}
 }
 private func silverOrb(_ time:Double)->some View {
  let angle=(time*1.5).truncatingRemainder(dividingBy:.pi*2.0)
  let scale:Double=frozen ? 1.0 : 1.0+0.025*sin(angle)
  return GeometryReader {g in
   let side=min(g.size.width,g.size.height)*0.62
   Circle()
    .fill(RadialGradient(colors:[.white,Color(white:0.72),Color(white:0.26),Color(white:0.05)],center:UnitPoint(x:0.34,y:0.26),startRadius:0,endRadius:side*0.86))
    .overlay(Circle().stroke(Color.white.opacity(0.20),lineWidth:0.75))
    .frame(width:side,height:side)
    .scaleEffect(scale)
    .position(x:g.size.width/2,y:g.size.height*0.36)
  }
 }
 private func portrait(_ time:Double)->some View {
  let name="watch-"+(avatar == "her2" ? "her2" : "her")
  let frame=name+String(format:"-%02d",Self.frameIndex(at:time))
  let target=frozen ? name+"-00" : frame
  let image=UIImage(named:target) ?? UIImage(named:name+"-00") ?? UIImage(named:name+"-poster") ?? UIImage()
  return Image(uiImage:image).resizable().interpolation(.high).antialiased(true).scaledToFill()
 }
}

/// The character with her backdrop feathered into black, plus a breathing silver halo during a call.
/// `full` is Home: nothing is feathered away, so she reaches every edge of the screen.
struct CompanionBust:View {
 var avatar:String;var height:CGFloat;var full=false;var live=false;var animated=true
 /// Veo watch loops are lit head-to-waist all the way to the bottom edge.
 static let torso:CGFloat=1.0
 @Environment(\.isLuminanceReduced) private var dimmed
 @Environment(\.accessibilityReduceMotion) private var reduced
 var body:some View {
  let width=height*320/390
  CompanionStage(avatar:avatar,animated:animated)
   .frame(width:width,height:height)
   .mask {
    Color.black.opacity(full ? 1 : 0)
    EllipticalGradient(stops:[.init(color:.black,location:0),.init(color:.black,location:0.62),.init(color:.clear,location:1)],center:UnitPoint(x:0.5,y:0.42),startRadiusFraction:0,endRadiusFraction:0.50)
   }
   .mask {
    Color.black.opacity(full ? 1 : 0)
    LinearGradient(stops:[.init(color:.clear,location:0),.init(color:.black,location:0.08),.init(color:.black,location:0.66),.init(color:.clear,location:0.94)],startPoint:.top,endPoint:.bottom)
   }
   .blendMode(.screen)
   .background {halo.frame(width:height*1.05,height:height*1.05).offset(y:-height*0.10).opacity(live ? 1 : 0)}
   .frame(width:width,height:height)
   .accessibilityHidden(true)
 }
 private var halo:some View {
  TimelineView(.animation(minimumInterval:1.0/30.0,paused:!live || dimmed || reduced)){context in
   let angle=(context.date.timeIntervalSinceReferenceDate*1.6).truncatingRemainder(dividingBy:.pi*2.0)
   let breath=(!live || dimmed || reduced) ? 0.5 : 0.5+0.5*sin(angle)
   Circle()
    .fill(RadialGradient(stops:[.init(color:.white.opacity(0.13),location:0),.init(color:.white.opacity(0.20),location:0.50),.init(color:.white.opacity(0.07),location:0.78),.init(color:.clear,location:1)],center:.center,startRadius:0,endRadius:height*0.52))
    .scaleEffect(0.94+0.06*breath)
    .opacity(0.65+0.35*breath)
  }
 }
}

/// Her whole face, hair to neck, centred in a circle for the chat dock: no ring, the edge simply fades.
struct CompanionMini:View {
 var avatar:String;var size:CGFloat=40
 var body:some View {
  let orb=avatar == "orb"
  // In the 320x390 frames both faces run from y 35 (hair) to 215 (neck), so 200 of the 390 fill the circle.
  let height=size*(orb ? 1.75 : 1.95),width=height*320/390
  let middle:CGFloat=orb ? 0.36 : 0.32
  // The circle alone sets the size: the taller picture can't push it down in the toolbar.
  Color.clear.frame(width:size,height:size)
   .overlay(alignment:.top){
    CompanionStage(avatar:avatar,animated:true)
     .frame(width:width,height:height)
     .offset(y:size/2-height*middle)
   }
   .mask {RadialGradient(stops:[.init(color:.black,location:0),.init(color:.black,location:0.88),.init(color:.clear,location:1)],center:.center,startRadius:0,endRadius:size/2)}
 }
}

struct CompanionHomeView:View {
 /// Where the one character view sits. Moving between these is the whole transition.
 private enum Pose {case home,voice,docked}
 /// Two screens, one under the other: the companion, then the manager's chat.
 private enum Page:Hashable {case home,chat}
 @EnvironmentObject var store:WatchSessionStore
 @Environment(\.accessibilityReduceMotion) private var reduced
 @State private var path=[String]()
 @State private var devices=false
 @State private var pose=Pose.home
 @State private var page:Page=Page.home
 private var avatar:String {store.snapshot.companion.avatar ?? "her"}
 private var statusLabel:String {
  if !store.snapshot.macOnline {return "Away"}
  if store.snapshot.counts.working>0 {return "\(store.snapshot.counts.working) active"}
  return "Ready"
 }
 var body:some View {
  NavigationStack(path:$path){
   TabView(selection:$page){
    homePage.tag(Page.home)
    // A call has the whole screen to itself.
    if pose != .voice {chatPage.tag(Page.chat)}
   }
   .tabViewStyle(.verticalPage)
   .navigationDestination(for:String.self){route in
    if route == "asks" {NeedsYouTriageView()} else {SidebarHubView(home:returnHome)}
   }
   .sheet(isPresented:$devices){DevicesWorkdesksView()}
   .onOpenURL {url in
    if url.host == "radar" {
     if pose == .voice {pose = .home}
     page = .home
     path=store.snapshot.counts.needsYou>0 ? ["asks"] : []
     store.refresh()
    }
   }
   .watchAtmosphere()
  }
  .tint(.white)
 }

 private var homePage:some View {
  ZStack {
   if pose == .voice {
    VoiceControls(close:endVoice).transition(.opacity)
   } else {
    homeControls.opacity(pose == .home ? 1 : 0).transition(.opacity)
   }
  }
  .frame(maxWidth:.infinity,maxHeight:.infinity)
  .background {stage.ignoresSafeArea()}
  .toolbar {
   if pose != .voice {
    ToolbarItem(placement:.topBarLeading){
     Button {devices=true} label: {
      FeynestMarkShape().fill(.white).frame(width:14,height:14)
       .frame(width:32,height:32).watchGlassCircle().contentShape(Circle())
     }.buttonStyle(.plain).accessibilityLabel("Devices and desks")
    }
   }
  }
 }

 @ViewBuilder private var chatPage:some View {
  if let agent=store.snapshot.activeChat {
   // Another workdesk's manager is another chat: nothing typed or scrolled carries over.
   AgentMiniChatView(agent:agent,home:pageHome).id(agent.terminalId)
  } else {
   NoChatView(devices:{devices=true},sidebar:{path.append("sidebar")})
  }
 }

 private var homeControls:some View {
  VStack(spacing:0){
   if store.snapshot.counts.needsYou>0 {
    Button {path.append("asks")} label: {
     HStack(spacing:5){
      Circle().fill(WatchTheme.needsYou).frame(width:6,height:6)
      Text(WatchTheme.needsYouLabel(store.snapshot.counts.needsYou)).font(.system(size:12,weight:.semibold)).foregroundStyle(.white)
     }.padding(.horizontal,11).padding(.vertical,5).watchGlassCapsule(WatchTheme.needsYou).contentShape(Capsule())
    }.buttonStyle(.plain)
   }
   Spacer(minLength:0)
   HStack(spacing:4){
    WatchOrbButton(symbol:"line.3.horizontal",label:"Sidebar"){path.append("sidebar")}
    VStack(spacing:0){
     Text(store.snapshot.companion.name).font(.footnote.weight(.semibold)).foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.8)
     Text(statusLabel).font(.caption2).foregroundStyle(.white.opacity(0.85)).lineLimit(1)
    }.frame(maxWidth:.infinity)
    WatchOrbButton(symbol:"mic.fill",label:"Talk",action:startVoice)
   }
   .watchDock()
   // Just enough shade for the name to read over her clothes. She stays visible through it.
   .background(alignment:.bottom){
    LinearGradient(colors:[.clear,.black.opacity(0.42)],startPoint:.top,endPoint:.bottom)
     .frame(height:78).allowsHitTesting(false)
   }
  }
  .ignoresSafeArea(edges:.bottom)
 }

 private var stage:some View {
  GeometryReader {g in
   WatchTheme.atmosphere
   let orb=avatar == "orb"
   // On Home she's framed so her lit torso, not the dark foot of the artwork, meets the bottom edge.
   let full=pose == .home && !orb
   let home=g.size.height*0.96
   // With a request waiting she steps back a little, so the amber pill never covers her face.
   let asking=store.snapshot.counts.needsYou>0
   let top:CGFloat=full ? (asking ? g.size.height*0.12 : 0) : pose == .home ? (asking ? g.size.height*0.24 : 6) : 4
   let scale:CGFloat=pose == .home ? (asking ? 0.82 : 1) : pose == .voice ? 0.74 : 0.34
   let height=full ? (g.size.height-top)/CompanionBust.torso : home*scale
   CompanionBust(avatar:avatar,height:height,full:full,live:pose == .voice && store.snapshot.companion.live)
    .position(x:g.size.width/2,y:pose == .docked ? g.size.height-home*0.09 : height/2+top)
  }
 }

 private func startVoice(){withAnimation(reduced ? nil : WatchTheme.morph){pose = .voice}}
 private func endVoice(){withAnimation(reduced ? nil : WatchTheme.morph){pose = .home}}
 /// From the chat under Home: she's one page up.
 private func pageHome(){withAnimation(reduced ? nil : WatchTheme.morph){page = .home}}
 /// Leaving a chat: Home appears with her where the dock had her, then she grows back into place.
 private func returnHome(){
  guard !reduced else {page = .home;path=[];return}
  var still=Transaction();still.disablesAnimations=true
  withTransaction(still){pose = .docked;page = .home;path=[]}
  DispatchQueue.main.asyncAfter(deadline:.now()+0.05){withAnimation(WatchTheme.morph){pose = .home}}
 }
}

/// Under Home when there's no chat to show: which it is, and the way to one.
struct NoChatView:View {
 @EnvironmentObject var store:WatchSessionStore
 var devices:()->Void;var sidebar:()->Void
 private var away:Bool {!store.snapshot.macOnline}
 var body:some View {
  VStack(spacing:4){
   Spacer(minLength:0)
   Text(away ? store.snapshot.macName+" is away" : "No chats here").font(.system(size:16,weight:.semibold)).foregroundStyle(.white).lineLimit(2)
   Text(away ? "The manager's chat comes back with it." : "Open a chat on your Mac, or switch workdesk.").font(.system(size:12)).foregroundStyle(WatchTheme.secondary)
   Spacer(minLength:0)
   Button("Devices & Desks",action:devices).buttonStyle(WatchPillStyle())
   Button("All threads",action:sidebar).buttonStyle(WatchPillStyle())
  }
  .multilineTextAlignment(.center).padding(.horizontal,6)
  .watchAtmosphere()
 }
}
