import Foundation
import WatchConnectivity
import UserNotifications
import ActivityKit
import OSLog
#if canImport(ExpoModulesCore)
import ExpoModulesCore
#endif

private let watchLog=Logger(subsystem:"com.feynest.mobile",category:"WatchNative")

private func watchError(_ message: String) -> NSError { NSError(domain:"FeynestWatch",code:1,userInfo:[NSLocalizedDescriptionKey:message]) }

/// A single WCSession delegate, serially confined to main. Commands carry no credentials.
final class PhoneWatchTransport: NSObject, WCSessionDelegate {
  static let shared = PhoneWatchTransport()
  var deliver: ((String) -> Void)?
  private let defaults = UserDefaults.standard
  private var inbox: [String: String] = [:]
  private var ledger: [String: String] = [:]
  private var replies: [String: [([String: Any]) -> Void]] = [:]
  private var order: [String] = []
  var failure: ((String)->Void)?
  private var latest: String?
  override init() {
    super.init()
    inbox = defaults.dictionary(forKey:"feynest.watch.inbox") as? [String:String] ?? [:]
    ledger = defaults.dictionary(forKey:"feynest.watch.ledger") as? [String:String] ?? [:]
    order = defaults.stringArray(forKey:"feynest.watch.order") ?? []
    latest = defaults.string(forKey:"feynest.watch.snapshot")
    for id in Array(inbox.keys) where ledger[id] != nil {inbox.removeValue(forKey:id)}
    persist()
  }
  func activate() {
    guard WCSession.isSupported() else {watchLog.info("WatchConnectivity unavailable");return}
    watchLog.info("Activating WatchConnectivity")
    WCSession.default.delegate=self
    if WCSession.default.activationState == .notActivated {WCSession.default.activate()}
  }
  func persist() { defaults.set(inbox,forKey:"feynest.watch.inbox");defaults.set(ledger,forKey:"feynest.watch.ledger");defaults.set(order,forKey:"feynest.watch.order") }
  func push(_ json: String) throws {
    guard let data=json.data(using:.utf8),data.count<16384,let obj=try JSONSerialization.jsonObject(with:data) as? [String:Any],obj["schemaVersion"] as? Int == 1 else {throw watchError("Invalid or oversized snapshot")}
    latest=json;defaults.set(json,forKey:"feynest.watch.snapshot")
    guard WCSession.isSupported() else {throw watchError("WatchConnectivity unavailable")}
    if WCSession.default.activationState == .activated {
      try WCSession.default.updateApplicationContext(["snapshot":json])
      if WCSession.default.isReachable {
        WCSession.default.sendMessage(["snapshot":json],replyHandler:nil,errorHandler:{[weak self] error in DispatchQueue.main.async {self?.failure?("Watch snapshot delivery: \(error.localizedDescription)")}})
      }
    }
  }
  func drain() { for id in order { if let json=inbox[id],ledger[id]==nil {deliver?(json)} } }
  func claim(_ id:String)->Bool {
    guard inbox[id] != nil,ledger[id]==nil else {return false}
    // Persist before JS side effects. An interrupted claim is never replayed automatically.
    ledger[id]="{\"id\":\"\(id)\",\"ok\":false,\"code\":\"pending\",\"message\":\"Check iPhone for the result\"}"
    persist();return true
  }
  func acknowledge(_ id:String,_ result:String) {
    guard ledger[id] != nil,let data=result.data(using:.utf8),data.count<=8192,(try? JSONSerialization.jsonObject(with:data)) != nil else {return}
    let commandData=inbox[id]?.data(using:.utf8)
    let command=commandData.flatMap{try? JSONSerialization.jsonObject(with:$0)} as? [String:Any]
    if command?["type"] as? String == "get_thread" {ledger.removeValue(forKey:id);order.removeAll{$0==id}}else{ledger[id]=result}
    inbox.removeValue(forKey:id);persist()
    replies.removeValue(forKey:id)?.forEach{$0(["result":result])}
    if WCSession.default.activationState == .activated {WCSession.default.transferUserInfo(["result":result])}
  }
  private func respond(_ payload:[String:Any],_ reply:(([String:Any])->Void)?) {if let reply {reply(payload)}else if WCSession.default.activationState == .activated {WCSession.default.transferUserInfo(payload)}}
  private func receive(_ payload:[String:Any],reply:(([String:Any])->Void)?=nil) {
    if payload["requestSnapshot"] as? Bool == true {reply?(latest.map{["snapshot":$0]} ?? [:]);return}
    guard let json=payload["command"] as? String,let data=json.data(using:.utf8),data.count<=8192,
      let c=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let id=c["id"] as? String,
      id.range(of:"^[A-Za-z0-9_-]{1,128}$",options:.regularExpression) != nil,
      let at=c["issuedAt"] as? Double,Date().timeIntervalSince1970*1000-at<300000,at-Date().timeIntervalSince1970*1000<30000 else {respond(["error":"Invalid or expired command"],reply);return}
    if let result=ledger[id] {respond(["result":result],reply);return}
    if inbox[id]==nil {
      for old in Array(inbox.keys) {if let value=inbox[old],let data=value.data(using:.utf8),let c=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let at=c["issuedAt"] as? Double,Date().timeIntervalSince1970*1000-at>300000 {inbox.removeValue(forKey:old)}}
      guard inbox.count<32 else {respond(["error":"iPhone command queue is full"],reply);return}
      inbox[id]=json;order.append(id)
      while order.count>256 {let old=order.removeFirst();inbox.removeValue(forKey:old);ledger.removeValue(forKey:old)}
    }
    if let reply {replies[id,default:[]].append(reply)}
    persist();deliver?(json)
    if reply != nil {DispatchQueue.main.asyncAfter(deadline:.now()+8){[weak self] in self?.replies.removeValue(forKey:id)?.forEach{$0(["pending":true,"id":id])}}}
  }
  func session(_ session:WCSession,activationDidCompleteWith state:WCSessionActivationState,error:Error?) {
    DispatchQueue.main.async {watchLog.info("WatchConnectivity activation completed: \(state.rawValue)"); if let error {self.failure?(error.localizedDescription)};if state == .activated,let json=self.latest {do {try session.updateApplicationContext(["snapshot":json])}catch{self.failure?(error.localizedDescription)}} }
  }
  func sessionDidBecomeInactive(_ session:WCSession) {}
  func sessionDidDeactivate(_ session:WCSession) {session.activate()}
  func session(_ session:WCSession,didReceiveMessage message:[String:Any],replyHandler:@escaping([String:Any])->Void) {DispatchQueue.main.async {self.receive(message,reply:replyHandler)}}
  func session(_ session:WCSession,didReceiveUserInfo userInfo:[String:Any]) {
    // Only explicitly queueable intents survive an unreachable phone. Never queue approvals/call toggles/Stop.
    guard let json=userInfo["command"] as? String,let data=json.data(using:.utf8),let c=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let type=c["type"] as? String,["say","createTask","answer_question"].contains(type) else {return}
    DispatchQueue.main.async {self.receive(userInfo)}
  }
}

@available(iOS 16.2, *)
@MainActor
final class WatchLiveActivity {
  static let shared=WatchLiveActivity()
  func update(_ json:String) async throws -> String {
    guard let data=json.data(using:.utf8),let v=try JSONSerialization.jsonObject(with:data) as? [String:Any] else {throw watchError("Invalid activity data")}
    let enabled=v["enabled"] as? Bool ?? false
    let rawWorkdesk=(v["workdeskName"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
    let rawAgent=(v["agentName"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
    let content=FeynestRadarAttributes.ContentState(
      working:max(0,v["working"] as? Int ?? 0),
      needsYou:max(0,v["needsYou"] as? Int ?? 0),
      summary:String((v["summary"] as? String ?? "All clear").prefix(120)),
      workdeskName:rawWorkdesk.isEmpty ? nil : String(rawWorkdesk.prefix(40)),
      agentName:rawAgent.isEmpty ? nil : String(rawAgent.prefix(36))
    )
    guard Bundle.main.object(forInfoDictionaryKey:"NSSupportsLiveActivities") as? Bool == true else {return "not-configured"}
    let existing=Activity<FeynestRadarAttributes>.activities
    watchLog.debug("Live Activity update: enabled=\(enabled), existing=\(existing.count)")
    if !enabled {for activity in existing {await activity.end(ActivityContent(state:content,staleDate:nil),dismissalPolicy:.immediate)};return "ended"}
    guard ActivityAuthorizationInfo().areActivitiesEnabled else {return "not-configured"}
    if existing.isEmpty {
      guard UIApplication.shared.applicationState == .active else {return "foreground-required"}
      _ = try Activity.request(attributes:FeynestRadarAttributes(),content:ActivityContent(state:content,staleDate:Date().addingTimeInterval(90)),pushType:nil)
    } else {for activity in existing {await activity.update(ActivityContent(state:content,staleDate:Date().addingTimeInterval(90)))}}
    return "active"
  }
}
import UIKit

#if canImport(ExpoModulesCore)
public final class FeynestWatchModule: Module {
  public func definition()->ModuleDefinition {
    Name("FeynestWatch")
    Events("onCommand", "onError")
    OnCreate {DispatchQueue.main.async {PhoneWatchTransport.shared.activate()}}
    OnStartObserving {DispatchQueue.main.async {PhoneWatchTransport.shared.deliver = {[weak self] json in self?.sendEvent("onCommand",["json":json])};PhoneWatchTransport.shared.failure = {[weak self] message in self?.sendEvent("onError",["message":message])};PhoneWatchTransport.shared.drain()}}
    OnStopObserving {DispatchQueue.main.async {PhoneWatchTransport.shared.deliver=nil;PhoneWatchTransport.shared.failure=nil}}
    Function("drainCommands") {DispatchQueue.main.async {PhoneWatchTransport.shared.drain()}}
    Function("isWatchPaired") {WCSession.isSupported() && WCSession.default.isPaired}
    AsyncFunction("pushSnapshot") {(json:String) in try PhoneWatchTransport.shared.push(json)}.runOnQueue(.main)
    AsyncFunction("claimCommand") {(id:String)->Bool in PhoneWatchTransport.shared.claim(id)}.runOnQueue(.main)
    Function("acknowledgeCommand") {(id:String,result:String) in DispatchQueue.main.async {PhoneWatchTransport.shared.acknowledge(id,result)}}
    AsyncFunction("startOrUpdateLiveActivity") {(json:String) async throws ->String in try await WatchLiveActivity.shared.update(json)}
    AsyncFunction("pingPhone") {(json:String) async throws in
      guard let data=json.data(using:.utf8),let v=try JSONSerialization.jsonObject(with:data) as? [String:String],let room=v["roomId"],let terminal=v["terminalId"],let request=v["requestId"],room.count<=128,terminal.count<=128,request.count<=128 else {throw watchError("Invalid approval handoff")}
      let center=UNUserNotificationCenter.current(),settings=await center.notificationSettings()
      guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {throw watchError("Enable Feynest notifications on iPhone, then open the pending request there")}
      let content=UNMutableNotificationContent();content.title="Confirm on iPhone";content.body="Open the pending Feynest approval and confirm with Face ID.";content.sound = .default
      content.userInfo=["feynest":["roomId":room,"terminalId":terminal,"requestId":request,"source":"watch"]]
      try await center.add(UNNotificationRequest(identifier:"feynest.watch.\(request)",content:content,trigger:nil))
    }
  }
}
#endif
