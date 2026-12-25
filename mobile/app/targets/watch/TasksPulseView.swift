import SwiftUI
struct TasksPulseView:View {
  @EnvironmentObject var store:WatchSessionStore
  @State private var dictate=false
  var body:some View {NavigationStack {List {
    Text("\(store.snapshot.counts.needsYou) needs you · \(store.snapshot.counts.working) working · \(store.snapshot.counts.tasksNext) next").font(.caption2).foregroundStyle(WatchTheme.secondary)
    Button("Speak task",systemImage:"plus"){dictate=true}.disabled(store.snapshot.workdeskId==nil)
    ForEach(store.snapshot.tasks){task in VStack(alignment:.leading,spacing:6){Text(task.title);Text(task.column.capitalized).font(.caption2).foregroundStyle(WatchTheme.secondary);if task.column=="next"{Button("Start task",systemImage:"play"){store.command("startTask",["taskId":task.id])}.disabled(!store.canAct || !store.pending.isEmpty)}}.listRowBackground(WatchTheme.card)}
    if store.snapshot.tasks.isEmpty {Text("No tasks in this workdesk").foregroundStyle(WatchTheme.secondary)}
  }.navigationTitle("Tasks").watchAtmosphere().sheet(isPresented:$dictate){WristDictationView(title:"New task"){store.command("createTask",["text":$0],queueable:true)}}}.tint(.white)}
}
