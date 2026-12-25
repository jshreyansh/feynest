import SwiftUI
struct SidebarHubView:View {
 @EnvironmentObject var store:WatchSessionStore
 var home:()->Void
 @State private var quiet=false;@State private var devices=false
 private var shown:[WatchSnapshotV1.Agent] {store.snapshot.agents.filter{$0.isManager}+store.snapshot.agents.filter{!$0.isManager && $0.quiet != true}}
 private var hidden:[WatchSnapshotV1.Agent] {store.snapshot.agents.filter{$0.quiet == true && !$0.isManager}}
 var body:some View {
  List {
   Button {devices=true} label: {
    HStack(spacing:7){
     FeynestMarkShape().fill(.white).frame(width:13,height:13)
     Text(store.snapshot.workdeskName ?? "Choose a workdesk").font(.system(size:16,weight:.semibold)).foregroundStyle(.white).lineLimit(1)
     Image(systemName:"chevron.down").font(.system(size:10,weight:.semibold)).foregroundStyle(WatchTheme.secondary)
     Spacer(minLength:0)
    }.contentShape(Rectangle())
   }
   .listRowBackground(Color.clear)
   .accessibilityHint("Switch device or workdesk")

   if !store.snapshot.macOnline || store.snapshot.stale {
    Button {devices=true} label: {
     VStack(alignment:.leading,spacing:2){
      Text(store.snapshot.macName+" is away").font(.system(size:13,weight:.semibold)).foregroundStyle(.white).lineLimit(1)
      Text("Last known. Replies will queue.").font(.system(size:12)).foregroundStyle(WatchTheme.secondary)
      Text("Switch device").font(.system(size:12,weight:.semibold)).foregroundStyle(.white).padding(.top,2)
     }.padding(.vertical,6)
    }.watchRow()
   }
   if store.snapshot.counts.needsYou>0 {
    NavigationLink {NeedsYouTriageView()} label: {
     HStack(spacing:8){
      Circle().fill(WatchTheme.needsYou).frame(width:6,height:6)
      Text("Needs you").font(.system(size:14,weight:.semibold)).foregroundStyle(.white)
      Spacer(minLength:4)
      Text("\(store.snapshot.counts.needsYou)").font(.system(size:14,weight:.semibold)).monospacedDigit().foregroundStyle(WatchTheme.needsYou)
     }.padding(.vertical,6)
    }.listRowBackground(RoundedRectangle(cornerRadius:18,style:.continuous).fill(WatchTheme.needsYou.opacity(0.18)))
   }
   ForEach(shown){agent in row(agent)}
   if !hidden.isEmpty {
    Button {withAnimation {quiet.toggle()}} label: {
     HStack {
      Text(hidden.count == 1 ? "1 quiet thread" : "\(hidden.count) quiet threads").font(.system(size:13,weight:.medium))
      Spacer()
      Image(systemName:quiet ? "chevron.up" : "chevron.down").font(.system(size:10,weight:.semibold))
     }.foregroundStyle(WatchTheme.secondary)
    }.watchRow()
    if quiet {ForEach(hidden){agent in row(agent)}}
   }
   Button {devices=true} label: {
    HStack {
     Text("Devices & Desks").font(.system(size:13,weight:.medium))
     Spacer()
     Image(systemName:"chevron.right").font(.system(size:10,weight:.semibold))
    }.foregroundStyle(WatchTheme.secondary)
   }.watchRow()
  }
  .listStyle(.carousel).environment(\.defaultMinListRowHeight,34).buttonStyle(.plain).watchAtmosphere()
  .sheet(isPresented:$devices){DevicesWorkdesksView()}
 }
 private func row(_ agent:WatchSnapshotV1.Agent)->some View {
  NavigationLink {AgentMiniChatView(agent:agent,home:home)} label: {
   HStack(spacing:9){
    AgentBadge(brand:agent.brand)
    VStack(alignment:.leading,spacing:1){
     HStack(spacing:5){
      Text(agent.name).font(.system(size:14,weight:.semibold)).foregroundStyle(.white).lineLimit(1)
      if agent.isManager {
       Text("MGR").font(.system(size:8,weight:.bold)).foregroundStyle(WatchTheme.secondary).fixedSize()
        .padding(.horizontal,4).padding(.vertical,1.5).background(Color.white.opacity(0.10),in:Capsule())
      }
     }
     Text(agent.summary.isEmpty ? (agent.running ? "Working" : "Idle") : agent.summary)
      .font(.system(size:12)).foregroundStyle(WatchTheme.secondary).lineLimit(1)
    }
    Spacer(minLength:4)
    Circle().fill(WatchTheme.status(agent)).frame(width:6,height:6)
     .accessibilityLabel(agent.status == "waiting" ? "Waiting" : agent.running ? "Working" : "Idle")
   }.padding(.vertical,6)
  }.watchRow()
 }
}
/// Brand marks in silver, so no agent brings its own colour onto the wrist.
struct AgentBadge:View {
 var brand:String?;var size:CGFloat=24
 var body:some View {
  Image("agent-"+(["claude","codex","antigravity","opencode","shell"].contains(brand ?? "") ? brand!:"shell"))
   .resizable().interpolation(.high).scaledToFit().frame(width:size,height:size).grayscale(1).brightness(0.12)
   .clipShape(RoundedRectangle(cornerRadius:size*0.25,style:.continuous)).accessibilityHidden(true)
 }
}
struct DevicesWorkdesksView:View {
 @EnvironmentObject var store:WatchSessionStore
 @Environment(\.dismiss) private var dismiss
 var body:some View {
  NavigationStack {
   List {
    ForEach(store.snapshot.devices ?? []){device in
     Section(device.name+(device.online ? "" : " · Away")){
      ForEach(device.workdesks){desk in
       Button {
        store.command("switch_workdesk",["macId":device.macId,"workdeskId":desk.workdeskId]);dismiss()
       } label: {
        HStack {
         Text(desk.name).font(.system(size:14,weight:.medium)).foregroundStyle(.white).lineLimit(2)
         Spacer(minLength:4)
         if desk.workdeskId == store.snapshot.workdeskId && device.macId == store.snapshot.macId {
          Image(systemName:"checkmark").font(.system(size:12,weight:.semibold)).foregroundStyle(.white)
         }
        }.padding(.vertical,6)
       }.watchRow()
      }
     }
    }
    Button("Refresh"){store.refresh()}.font(.system(size:13,weight:.medium)).foregroundStyle(WatchTheme.secondary).watchRow()
   }
   .environment(\.defaultMinListRowHeight,34).buttonStyle(.plain).navigationTitle("Devices & Desks").watchAtmosphere()
  }.tint(WatchTheme.sheetTint)
 }
}
