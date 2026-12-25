import Foundation
import WatchConnectivity
import WidgetKit
import SwiftUI

final class WatchSessionStore:NSObject,ObservableObject,WCSessionDelegate {
  @Published var threads:[String:[WatchMessage]]=[:]
  private var threadRequests:[String:String]=[:]
  func loadThread(_ terminalId:String){command("get_thread",["terminalId":terminalId])}
  func appendLocalMessage(_ terminalId:String,text:String){
    var list=threads[terminalId] ?? []
    list.append(WatchMessage(id:"local-\(UUID().uuidString)",role:"user",text:text))
    threads[terminalId]=list
  }
  @Published var snapshot=WatchSnapshotV1.cached()
  @Published var reachable=false
  @Published var notice:String?
  @Published var pending=Set<String>()
  private var transfers:[String:WCSessionUserInfoTransfer]=[:]
  override init(){super.init();if WCSession.isSupported(){WCSession.default.delegate=self;WCSession.default.activate()}}
  var canAct:Bool {reachable && snapshot.macOnline && !snapshot.stale}
  func refresh(){guard WCSession.default.activationState == .activated,WCSession.default.isReachable else{return};WCSession.default.sendMessage(["requestSnapshot":true],replyHandler:{v in DispatchQueue.main.async {self.receive(v)}},errorHandler:{e in DispatchQueue.main.async {self.notice=e.localizedDescription}})}
  @discardableResult
  func command(_ type:String,_ fields:[String:Any]=[:],queueable:Bool=false)->Bool{
    let id=UUID().uuidString
    var c:[String:Any]=["id":id,"type":type,"issuedAt":Date().timeIntervalSince1970*1000]
    if let mac=snapshot.macId{c["macId"]=mac};if let wd=snapshot.workdeskId{c["workdeskId"]=wd}
    for(k,v) in fields {c[k]=v}
    guard let data=try? JSONSerialization.data(withJSONObject:c),data.count<=8192,let json=String(data:data,encoding:.utf8) else {notice="Message is too long";return false}
    guard WCSession.default.activationState == .activated else {notice="Connecting to iPhone…";return false}
    if WCSession.default.isReachable {
      if type == "get_thread",let terminal=fields["terminalId"] as? String {threadRequests[id]=terminal}
      pending.insert(id);notice="Sending…"
      // A lost asynchronous acknowledgement must not disable every control forever.
      // Never automatically retry a command that may already have executed.
      DispatchQueue.main.asyncAfter(deadline:.now()+30){[weak self] in
        guard let self,self.pending.remove(id) != nil else{return}
        self.threadRequests.removeValue(forKey:id)
        self.notice="Not confirmed. Check iPhone before retrying."
      }
      WCSession.default.sendMessage(["command":json],replyHandler:{v in DispatchQueue.main.async {self.receive(v);if v["pending"] as? Bool == true {self.notice="Waiting for iPhone…"}else{self.pending.remove(id)}}},errorHandler:{e in DispatchQueue.main.async {self.pending.remove(id);self.threadRequests.removeValue(forKey:id);self.notice="Not confirmed. Check iPhone before retrying. \(e.localizedDescription)"}})
    }else if queueable && ["say","createTask","answer_question"].contains(type){
      transfers[id]=WCSession.default.transferUserInfo(["command":json]);notice="Queued for iPhone · expires in 5 minutes"
    }else{notice="Open Feynest on your iPhone";return false}
    return true
  }
  private func receive(_ payload:[String:Any]){
    if let json=payload["snapshot"] as? String,let data=json.data(using:.utf8),data.count<16384,let s=try? JSONDecoder().decode(WatchSnapshotV1.self,from:data),s.schemaVersion==1,s.updatedAt>=snapshot.updatedAt {
      snapshot=s;UserDefaults(suiteName:WatchSnapshotV1.group)?.set(data,forKey:"watch.snapshot");WidgetCenter.shared.reloadAllTimelines()
    }
    if let result=payload["result"] as? String,let data=result.data(using:.utf8),let r=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {
      if let id=r["id"] as? String {
        pending.remove(id);transfers.removeValue(forKey:id)
        if let terminal=threadRequests.removeValue(forKey:id),let messages=r["messages"] as? [[String:Any]],let bytes=try? JSONSerialization.data(withJSONObject:messages),let decoded=try? JSONDecoder().decode([WatchMessage].self,from:bytes){threads[terminal]=decoded}
      };notice=r["message"] as? String
    }
    if let error=payload["error"] as? String{notice=error}
  }
  func session(_ session:WCSession,activationDidCompleteWith state:WCSessionActivationState,error:Error?){DispatchQueue.main.async {self.reachable=session.isReachable;self.receive(session.receivedApplicationContext);if let error {self.notice=error.localizedDescription};self.refresh()}}
  func sessionReachabilityDidChange(_ session:WCSession){DispatchQueue.main.async {self.reachable=session.isReachable;if self.reachable {self.refresh()}}}
  func session(_ session:WCSession,didReceiveApplicationContext applicationContext:[String:Any]){DispatchQueue.main.async{self.receive(applicationContext)}}
  func session(_ session:WCSession,didReceiveMessage message:[String:Any]){DispatchQueue.main.async{self.receive(message)}}
  func session(_ session:WCSession,didReceiveUserInfo userInfo:[String:Any]){DispatchQueue.main.async{self.receive(userInfo)}}
}
