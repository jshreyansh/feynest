import Foundation
import SwiftUI

struct WatchSnapshotV1: Codable {
  struct Counts: Codable {var working:Int;var needsYou:Int;var tasksNext:Int}
  struct Choice: Codable, Identifiable {var id:String;var label:String;var recommended:Bool?}
  struct Question: Codable, Identifiable {var id:String;var prompt:String;var multiSelect:Bool;var allowOther:Bool;var options:[Choice]}
  struct Ask: Codable, Identifiable {
    var kind:String;var terminalId:String;var requestId:String;var agentName:String;var prompt:String;var risky:Bool;var onPhoneOnly:Bool;var questions:[Question]?
    var workdeskId:String?;var workdeskName:String?
    var id:String {terminalId+":"+requestId}
  }
  struct Agent: Codable, Identifiable {var terminalId:String;var name:String;var isManager:Bool;var chat:Bool;var running:Bool;var status:String;var summary:String;var brand:String?;var quiet:Bool?;var id:String {terminalId}}
  struct TaskItem: Codable, Identifiable {var id:String;var title:String;var column:String}
  struct Companion: Codable {var name:String;var live:Bool;var muted:Bool;var phase:String;var caption:String;var avatar:String?;var notice:String?}
  struct Workdesk:Codable,Identifiable {var workdeskId:String;var name:String;var working:Int;var needsYou:Int;var id:String {workdeskId}}
  struct Device:Codable,Identifiable {var macId:String;var name:String;var online:Bool;var workdesks:[Workdesk];var id:String {macId}}
  var devices:[Device]?
  var schemaVersion:Int;var updatedAt:Double;var macId:String?;var macName:String;var macOnline:Bool;var workdeskId:String?;var workdeskName:String?
  var counts:Counts;var needsYou:[Ask];var agents:[Agent];var tasks:[TaskItem];var companion:Companion
  func isStale(at date:Date)->Bool {updatedAt<=0 || date.timeIntervalSince1970*1000-updatedAt>=90000}
  var stale:Bool {isStale(at:Date())}
  static let empty=WatchSnapshotV1(schemaVersion:1,updatedAt:0,macName:"iPhone",macOnline:false,counts:Counts(working:0,needsYou:0,tasksNext:0),needsYou:[],agents:[],tasks:[],companion:Companion(name:"Companion",live:false,muted:false,phase:"off",caption:""))
  /// The chat under Home: the workdesk's manager, or else its first chat. Nothing while the Mac is away.
  var activeChat:Agent? {
    guard macOnline else {return nil}
    return agents.first{$0.isManager && $0.chat} ?? agents.first{$0.chat}
  }
  static let group="group.com.feynest.mobile"
  static func cached()->WatchSnapshotV1 {
    guard let data=UserDefaults(suiteName:group)?.data(forKey:"watch.snapshot"),let s=try? JSONDecoder().decode(Self.self,from:data),s.schemaVersion==1 else {return .empty};return s
  }
}
struct WatchMessage:Codable,Identifiable {var id:String;var role:String;var text:String}
/// Monochrome silver on OLED black. Only two colours carry meaning: amber (needs you, muted) and crimson (stop, end, deny, high risk).
enum WatchTheme {
 static let background=Color.black
 static let card=Color.white.opacity(0.10)
 static let ink=Color.white
 static let secondary=Color.white.opacity(0.62)
 static let active=Color(white:0.88)
 static let idle=Color.white.opacity(0.30)
 static let charcoal=Color(white:0.14)
 static let needsYou=Color(red:1,green:159/255,blue:10/255)
 static let crimson=Color(red:1,green:69/255,blue:58/255)
 static let morph=Animation.spring(response:0.42,dampingFraction:0.86)
 static let atmosphere=gradient(charcoal)
 static func gradient(_ top:Color)->LinearGradient {LinearGradient(colors:[top,.black],startPoint:.top,endPoint:UnitPoint(x:0.5,y:0.62))}
 /// Sheets paint their close button in the tint, so it has to be dark enough for a white cross.
 static let sheetTint=Color(white:0.24)
 static func needsYouLabel(_ count:Int)->String {count == 1 ? "1 needs you" : "\(count) need you"}
 static func status(_ agent:WatchSnapshotV1.Agent)->Color {agent.status == "waiting" ? needsYou : agent.running ? active : idle}
}
/// Liquid Glass on watchOS 26, a quiet translucent fill before it. A nil tint is clear silver glass.
private struct WatchGlassBackground<S:Shape>:ViewModifier {
 var shape:S;var tint:Color?;var interactive:Bool
 func body(content:Content)->some View {
  if #available(watchOS 26.0,iOS 26.0,*) {
   content.background {Color.clear.glassEffect(glass,in:shape)}
  } else {
   content.background {shape.fill((tint ?? .white).opacity(tint == nil ? 0.14 : 0.28)).overlay(shape.stroke(Color.white.opacity(0.16),lineWidth:0.5))}
  }
 }
 @available(watchOS 26.0,iOS 26.0,*) private var glass:Glass {
  let base=tint.map {Glass.regular.tint($0.opacity(0.28))} ?? .regular
  return interactive ? base.interactive() : base
 }
}
extension View {
 /// Charcoal falling to black. Only the Needs You screens pass a colour, and it stays faint.
 func watchAtmosphere(_ tint:Color?=nil)->some View {
  containerBackground(WatchTheme.gradient(tint?.opacity(0.26) ?? WatchTheme.charcoal),for:.navigation)
 }
 func watchGlass(_ tint:Color?=nil,cornerRadius:CGFloat=20)->some View {
  modifier(WatchGlassBackground(shape:RoundedRectangle(cornerRadius:cornerRadius,style:.continuous),tint:tint,interactive:false))
 }
 func watchGlassCapsule(_ tint:Color?=nil,interactive:Bool=true)->some View {
  modifier(WatchGlassBackground(shape:Capsule(),tint:tint,interactive:interactive))
 }
 func watchGlassCircle(_ tint:Color?=nil,interactive:Bool=true)->some View {
  modifier(WatchGlassBackground(shape:Circle(),tint:tint,interactive:interactive))
 }
 /// Corner controls sit at the bottom edge, inset enough to follow the display's rounded corners.
 func watchDock()->some View {padding(.horizontal,8).padding(.bottom,10)}
 /// The quiet rounded platter behind list rows.
 func watchRow()->some View {
  listRowBackground(RoundedRectangle(cornerRadius:18,style:.continuous).fill(WatchTheme.card))
 }
}
/// The glyph of an orb, shared by buttons and text field links.
struct WatchOrbLabel:View {
 var symbol:String;var tint:Color?=nil;var size:CGFloat=40;var glyph:CGFloat=16
 var body:some View {
  Image(systemName:symbol).font(.system(size:glyph,weight:.semibold)).foregroundStyle(.white)
   .frame(width:size,height:size).watchGlassCircle(tint).contentShape(Circle())
 }
}
struct WatchOrbButton:View {
 var symbol:String;var label:String;var tint:Color?=nil;var size:CGFloat=40;var glyph:CGFloat=16;var action:()->Void
 var body:some View {
  Button(action:action){WatchOrbLabel(symbol:symbol,tint:tint,size:size,glyph:glyph)}.buttonStyle(.plain).accessibilityLabel(label)
 }
}
/// Full-width glass action. Neutral unless a semantic tint is passed.
struct WatchPillStyle:ButtonStyle {
 var tint:Color?=nil
 @Environment(\.isEnabled) private var enabled
 func makeBody(configuration:Configuration)->some View {
  configuration.label.font(.system(size:14,weight:.semibold)).foregroundStyle(.white).multilineTextAlignment(.center)
   .padding(.horizontal,12).padding(.vertical,8).frame(maxWidth:.infinity,minHeight:38)
   .watchGlassCapsule(tint).contentShape(Capsule())
   .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.45)
 }
}
