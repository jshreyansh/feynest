import SwiftUI
@main struct FeynestWatchApp:App {
 @StateObject private var store=WatchSessionStore()
 var body:some Scene {WindowGroup {CompanionHomeView().environmentObject(store).preferredColorScheme(.dark)}}
}
struct WristDictationView:View {
 var title:String;var send:(String)->Void
 @Environment(\.dismiss) private var dismiss
 var body:some View {ScrollView {TextFieldLink(title){value in let text=value.trimmingCharacters(in:.whitespacesAndNewlines);if !text.isEmpty {send(text);dismiss()}}}.navigationTitle(title).watchAtmosphere()}
}
