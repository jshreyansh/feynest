import SwiftUI
struct NeedsYouTriageView:View {
 @EnvironmentObject var store:WatchSessionStore
 @State private var selected=""
 var body:some View {TabView(selection:$selected) {ForEach(store.snapshot.needsYou){ask in ScrollView {WatchAskCard(ask:ask,primaryAction:selected == ask.id)}.watchAtmosphere(ask.risky ? WatchTheme.crimson:WatchTheme.needsYou).tag(ask.id)}}.tabViewStyle(.verticalPage).navigationTitle("Needs you")
 .onAppear {selectAvailable()}.onChange(of:store.snapshot.needsYou.map(\.id)){selectAvailable()}}
 private func selectAvailable(){if !store.snapshot.needsYou.contains(where:{$0.id == selected}) {selected=store.snapshot.needsYou.first?.id ?? ""}}

}
/// One answer to a question. A card, not a pill: labels run to several lines, and a pill that tall is a blob.
struct WatchOptionStyle:ButtonStyle {
  var selected=false
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration:Configuration)->some View {
    let shape=RoundedRectangle(cornerRadius:16,style:.continuous)
    configuration.label
      .font(.system(size:13,weight:.medium)).foregroundStyle(.white).multilineTextAlignment(.leading)
      .padding(.horizontal,12).padding(.vertical,9)
      .frame(maxWidth:.infinity,minHeight:38,alignment:.leading)
      .background(Color.white.opacity(selected ? 0.22:0.10),in:shape)
      .overlay {shape.strokeBorder(Color.white.opacity(selected ? 0.50:0.16),lineWidth:selected ? 1:0.5)}
      .contentShape(shape)
      .opacity(enabled ? (configuration.isPressed ? 0.7:1):0.45)
  }
}
struct WatchOptionLabel:View {
  var text:String
  var recommended=false
  /// What sits at the end of the row: the tick box of a form, or nothing.
  var symbol:String?=nil
  var body:some View {
    HStack(spacing:8){
      VStack(alignment:.leading,spacing:2){
        Text(text).lineLimit(5).fixedSize(horizontal:false,vertical:true)
        if recommended {Text("Recommended").font(.system(size:11,weight:.semibold)).foregroundStyle(WatchTheme.needsYou).lineLimit(1)}
      }.frame(maxWidth:.infinity,alignment:.leading)
      if let symbol {Image(systemName:symbol).font(.system(size:14,weight:.medium)).foregroundStyle(.white.opacity(0.85)).accessibilityHidden(true)}
    }
  }
}
/// Common single-choice questions and approvals resolve directly from the Radar card.
struct WatchAskCard:View {
  var ask:WatchSnapshotV1.Ask
  var primaryAction=true
  @EnvironmentObject var store:WatchSessionStore
  private var scope:[String:Any] {["terminalId":ask.terminalId,"requestId":ask.requestId,"workdeskId":ask.workdeskId ?? store.snapshot.workdeskId ?? ""]}
  private var busy:Bool {!store.canAct || !store.pending.isEmpty}
  var body:some View {
    VStack(alignment:.leading,spacing:8){
      VStack(alignment:.leading,spacing:4){
        Text(ask.agentName).font(.system(size:12,weight:.medium)).foregroundStyle(WatchTheme.secondary).lineLimit(1)
        if ask.risky {
          Label("High risk · Face ID required",systemImage:"exclamationmark.shield.fill").font(.system(size:11,weight:.semibold)).foregroundStyle(WatchTheme.crimson).lineLimit(1).minimumScaleFactor(0.8)
        }
        Text(ask.prompt).font(.system(size:15,weight:.medium)).lineSpacing(1.5).foregroundStyle(.white).lineLimit(4)
      }
      .padding(.horizontal,12).padding(.vertical,10).frame(maxWidth:.infinity,alignment:.leading)
      .background(WatchTheme.card,in:RoundedRectangle(cornerRadius:18,style:.continuous))
      if ask.kind=="approval" {
        // A risky request is never allowed from the wrist: it can only be confirmed on the iPhone, or denied.
        Button(ask.risky ? "Confirm on iPhone":"Allow · 2× tap",systemImage:ask.risky ? "lock.shield":"checkmark"){
          store.command(ask.risky ? "confirm_on_phone":"allow_approval",scope)
        }.buttonStyle(WatchPillStyle(tint:ask.risky ? nil:WatchTheme.needsYou)).handGestureShortcut(.primaryAction,isEnabled:!ask.risky && primaryAction).disabled(busy)
        Button("Deny",role:.destructive){store.command("deny_approval",scope)}.buttonStyle(WatchPillStyle(tint:WatchTheme.crimson)).disabled(busy)
      }else if !ask.onPhoneOnly,let questions=ask.questions,questions.count==1,let q=questions.first,!q.multiSelect {
        ForEach(q.options){option in Button {var fields=scope;fields["answers"]=[q.id:[option.id]];store.command("answer_question",fields,queueable:true)} label:{WatchOptionLabel(text:option.label,recommended:option.recommended==true)}.buttonStyle(WatchOptionStyle()).disabled(!store.pending.isEmpty)}
      }
      if ask.kind=="question" {NavigationLink {WatchAskView(ask:ask)} label:{WatchOptionLabel(text:ask.onPhoneOnly ? "Where to answer":"Dictate / more",symbol:"chevron.right")}.buttonStyle(WatchOptionStyle())}
    }.padding(.horizontal,2).padding(.bottom,8)
  }
}
struct WatchAskView:View {
  var ask:WatchSnapshotV1.Ask
  @EnvironmentObject var store:WatchSessionStore
  @State private var answers:[String:[String]]=[:]
  @State private var other:[String:String]=[:]
  var body:some View {ScrollView {VStack(alignment:.leading,spacing:8){
    Text(ask.agentName).font(.caption).foregroundStyle(WatchTheme.secondary).padding(.horizontal,6)
    if ask.kind=="approval" {
      Text(ask.prompt)
      Button(ask.risky ? "Confirm on iPhone":"Allow · 2× tap",systemImage:ask.risky ? "iphone":"checkmark"){act(ask.risky ? "confirm_on_phone":"allow_approval")}
        .buttonStyle(WatchPillStyle(tint:ask.risky ? nil:WatchTheme.needsYou)).handGestureShortcut(.primaryAction,isEnabled:!ask.risky).disabled(!store.canAct || !store.pending.isEmpty)
      Button("Deny",role:.destructive){act("deny_approval")}.buttonStyle(WatchPillStyle(tint:WatchTheme.crimson)).disabled(!store.canAct || !store.pending.isEmpty)
    }else if ask.onPhoneOnly {Text(ask.prompt);Text("Open this request on your Mac or iPhone").font(.caption)}
    else {
      ForEach(ask.questions ?? []){q in
        Text(q.prompt).font(.system(size:15,weight:.semibold)).fixedSize(horizontal:false,vertical:true).padding(.horizontal,6)
        ForEach(q.options){o in
          let on=answers[q.id,default:[]].contains(o.id)
          Button{select(q,o.id)}label:{WatchOptionLabel(text:o.label,recommended:o.recommended==true,symbol:q.multiSelect ? (on ? "checkmark.square.fill":"square"):(on ? "checkmark.circle.fill":"circle"))}
            .buttonStyle(WatchOptionStyle(selected:on)).accessibilityAddTraits(on ? .isSelected:[])
        }
        if q.allowOther {
          let typed=other[q.id] ?? ""
          TextFieldLink(prompt:Text("Your answer")){WatchOptionLabel(text:typed.isEmpty ? "Type or dictate…":typed,symbol:typed.isEmpty ? "keyboard":"checkmark.circle.fill")} onSubmit:{other[q.id]=$0.trimmingCharacters(in:.whitespacesAndNewlines);if !q.multiSelect {answers[q.id]=[]}}
            .buttonStyle(WatchOptionStyle(selected:!typed.isEmpty))
        }
      }
      Button("Send answers"){var fields=scope;fields["answers"]=answers;fields["other"]=other.filter{!$0.value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty};store.command("answer_question",fields,queueable:true)}.buttonStyle(WatchPillStyle()).disabled(!complete || !store.pending.isEmpty)
    }
    if let notice=store.notice{Text(notice).font(.caption2)}
  }.padding(.horizontal,2).padding(.bottom,8)}.navigationTitle("Needs you").watchAtmosphere(ask.risky ? WatchTheme.crimson:WatchTheme.needsYou)}
  private var scope:[String:Any]{["terminalId":ask.terminalId,"requestId":ask.requestId,"workdeskId":ask.workdeskId ?? store.snapshot.workdeskId ?? ""]}
  private func act(_ type:String){store.command(type,scope)}
  private var complete:Bool {!(ask.questions ?? []).isEmpty && (ask.questions ?? []).allSatisfy{!(answers[$0.id] ?? []).isEmpty || !(other[$0.id] ?? "").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty}}
  private func select(_ q:WatchSnapshotV1.Question,_ id:String){var selected=answers[q.id] ?? [];if q.multiSelect {if selected.contains(id){selected.removeAll{$0==id}}else{selected.append(id)}}else{selected=[id];other[q.id]=""};answers[q.id]=selected}
}
