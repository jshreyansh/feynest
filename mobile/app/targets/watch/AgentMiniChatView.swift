import SwiftUI
import WatchKit

/// Opens the system's dictation on tap. A TextFieldLink can't: it opens whichever input was used last, so often the keyboard.
/// With no suggestions and plain text there's nothing to choose between, and WatchKit goes to dictation.
enum WatchDictation {
 /// False if there's no screen to present on. `done` gets nothing when it's cancelled.
 @MainActor static func start(_ done:@escaping (String)->Void)->Bool {
  let app=WKApplication.shared()
  guard let screen=app.visibleInterfaceController ?? app.rootInterfaceController else {return false}
  screen.presentTextInputController(withSuggestions:nil,allowedInputMode:.plain){results in
   if let words=results?.first as? String {done(words)}
  }
  return true
 }
}

struct AgentMiniChatView:View {
 var agent:WatchSnapshotV1.Agent;var home:()->Void
 @EnvironmentObject var store:WatchSessionStore
 @State private var unsent:String?
 @State private var noDictation=false
 /// At the newest message. Reading further up, or on the way back to Home, nothing pulls you down again.
 @State private var following=true
 private var liveAgent:WatchSnapshotV1.Agent {store.snapshot.agents.first{$0.terminalId == agent.terminalId} ?? agent}
 private var messages:[WatchMessage] {
  if let list=store.threads[agent.terminalId],!list.isEmpty {return list}
  if !liveAgent.summary.isEmpty {return [WatchMessage(id:"summary",role:"assistant",text:liveAgent.summary)]}
  return []
 }
 var body:some View {
  ScrollViewReader {proxy in
   ScrollView {
    VStack(alignment:.leading,spacing:8){
     HStack(spacing:6){
      AgentBadge(brand:agent.brand,size:18)
      Circle().fill(WatchTheme.status(liveAgent)).frame(width:6,height:6)
      Text(liveAgent.status == "waiting" ? "Waiting" : liveAgent.running ? "Working" : "Idle")
       .font(.system(size:12,weight:.medium))
       .foregroundStyle(WatchTheme.secondary)
      Spacer()
     }
     .padding(.horizontal,4)

     if messages.isEmpty {
      Text("No messages yet").font(.system(size:14)).foregroundStyle(WatchTheme.secondary).padding(.horizontal,4).padding(.vertical,8)
     } else {
      ForEach(messages){message in
       let mine=message.role == "user"
       let shape=RoundedRectangle(cornerRadius:16,style:.continuous)
       HStack(spacing:0){
        if mine {Spacer(minLength:20)}
        Text(message.text)
         .font(.system(size:14))
         .lineSpacing(1.5)
         .foregroundStyle(.white)
         .fixedSize(horizontal:false,vertical:true)
         .padding(.horizontal,11)
         .padding(.vertical,8)
         .background(Color.white.opacity(mine ? 0.22 : 0.10),in:shape)
         .overlay {if mine {shape.strokeBorder(Color.white.opacity(0.16),lineWidth:0.5)}}
        if !mine {Spacer(minLength:10)}
       }
       .id(message.id)
      }
     }

     if liveAgent.chat && !liveAgent.running {
      // They wrap. A row that scrolls sideways in here makes the pager take swipes from the middle of the messages.
      WrapLayout(spacing:6){
       ForEach(["Looks good","Continue","Status?"],id:\.self){reply in
        Button {send(reply,via:"tap")} label: {
         Text(reply)
          .font(.system(size:11,weight:.medium))
          .foregroundStyle(.white)
          .lineLimit(1)
          .fixedSize()
          .padding(.horizontal,11)
          .padding(.vertical,7)
          .background(Color.white.opacity(0.12),in:Capsule())
          .contentShape(Capsule())
        }
        .buttonStyle(.plain)
       }
      }
     }

     if let draft=unsent {
      VStack(alignment:.leading,spacing:6){
       Text("Not sent").font(.system(size:12,weight:.semibold)).foregroundStyle(WatchTheme.secondary)
       Text(draft).font(.system(size:14)).lineSpacing(1.5).foregroundStyle(.white)
       Button("Retry"){send(draft,via:"tap")}.buttonStyle(WatchPillStyle())
      }
     }
     if noDictation {
      Text("Dictation didn't open. Use the keyboard's mic.").font(.system(size:12)).foregroundStyle(WatchTheme.secondary).padding(.horizontal,4)
     }
     if let notice=store.notice,!notice.isEmpty,notice != "Loaded" {
      Text(notice).font(.system(size:11)).foregroundStyle(WatchTheme.secondary).padding(.horizontal,4)
     }

     // The list runs to the bottom edge, so this is the room the dock needs: the newest message stops above it.
     Color.clear.frame(height:Self.dockRoom).id("bottom")
    }
    .padding(.horizontal,4)
   }
   // In this order the shade is measured from the screen's edge, like the list, and not from the top of the dock.
   .overlay(alignment:.bottom){dockScrim}
   .ignoresSafeArea(edges:.bottom)
   .onAppear {
    store.loadThread(agent.terminalId)
    DispatchQueue.main.asyncAfter(deadline:.now()+0.1){proxy.scrollTo("bottom",anchor:.bottom)}
   }
   .onScrollGeometryChange(for:Bool.self){g in
    g.contentOffset.y+g.containerSize.height >= g.contentSize.height+g.contentInsets.bottom-40
   } action:{_,end in following=end}
   .onChange(of:messages.map { $0.id + $0.text }){
    guard following || messages.last?.role == "user" else {return}
    withAnimation(.easeOut(duration:0.2)){proxy.scrollTo("bottom",anchor:.bottom)}
   }
  }
  .toolbar {
   ToolbarItemGroup(placement:.bottomBar){
    if liveAgent.chat {
     TextFieldLink(prompt:Text("Reply to \(agent.name)")){
      WatchOrbLabel(symbol:"keyboard",size:38,glyph:15)
     } onSubmit: {value in
      send(value,via:"tap")
     }
     .buttonStyle(.plain)
     .accessibilityLabel("Type a reply")
    } else {
     Color.clear.frame(width:38,height:38)
    }

    Spacer(minLength:6)

    Button(action:home){
     CompanionMini(avatar:store.snapshot.companion.avatar ?? "her").contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Companion Home")

    Spacer(minLength:6)

    // The Mac only interrupts chats, so a running terminal gets no Stop that would be refused.
    if liveAgent.running && liveAgent.chat {
     WatchOrbButton(symbol:"stop.fill",label:"Stop turn",tint:WatchTheme.crimson,size:38,glyph:15){
      store.command("stop",["terminalId":agent.terminalId])
     }
    } else if liveAgent.chat {
     WatchOrbButton(symbol:"mic.fill",label:"Dictate a reply",size:38,glyph:15,action:dictate)
    } else {
     Text("Log").font(.system(size:11,weight:.medium)).foregroundStyle(WatchTheme.secondary).frame(width:38)
    }
   }
  }
  .navigationTitle(agent.name)
  .navigationBarTitleDisplayMode(.inline)
  .watchAtmosphere()
 }

 private static let dockRoom:CGFloat=60
 /// Older messages scrolling under the dock go to black before they reach the buttons or her face.
 private var dockScrim:some View {
  LinearGradient(stops:[.init(color:.clear,location:0),.init(color:.black.opacity(0.92),location:0.36),.init(color:.black,location:0.6)],startPoint:.top,endPoint:.bottom)
   .frame(height:72).allowsHitTesting(false).accessibilityHidden(true)
 }

 private func dictate(){noDictation = !WatchDictation.start {words in send(words,via:"voice")}}

 private func send(_ raw:String,via:String){
  let text=raw.trimmingCharacters(in:.whitespacesAndNewlines)
  guard !text.isEmpty else {return}
  guard store.command("say",["terminalId":agent.terminalId,"text":text,"via":via],queueable:true) else {unsent=text;return}
  unsent=nil
  store.appendLocalMessage(agent.terminalId,text:text)
  DispatchQueue.main.asyncAfter(deadline:.now()+1.6){store.loadThread(agent.terminalId)}
 }
}

/// Left to right, on to a new line when the next one doesn't fit.
struct WrapLayout:Layout {
 var spacing:CGFloat=6
 private func place(_ subviews:Subviews,in width:CGFloat)->(at:[CGPoint],size:CGSize) {
  var at:[CGPoint]=[],x:CGFloat=0,y:CGFloat=0,line:CGFloat=0,widest:CGFloat=0
  for view in subviews {
   let size=view.sizeThatFits(.unspecified)
   if x>0,x+size.width>width {x=0;y+=line+spacing;line=0}
   at.append(CGPoint(x:x,y:y))
   x+=size.width+spacing;line=max(line,size.height);widest=max(widest,x-spacing)
  }
  return (at,CGSize(width:widest,height:y+line))
 }
 func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ())->CGSize {place(subviews,in:proposal.width ?? .infinity).size}
 func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
  for (view,point) in zip(subviews,place(subviews,in:bounds.width).at) {
   view.place(at:CGPoint(x:bounds.minX+point.x,y:bounds.minY+point.y),proposal:.unspecified)
  }
 }
}
