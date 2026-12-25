import ActivityKit

/// Compile this file into both the phone module and iOS widget extension.
@available(iOS 16.2, *)
public struct FeynestRadarAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    public var working: Int
    public var needsYou: Int
    public var summary: String
    public var workdeskName: String? = nil
    public var agentName: String? = nil
    public init(working: Int, needsYou: Int, summary: String, workdeskName: String? = nil, agentName: String? = nil) {
      self.working = working
      self.needsYou = needsYou
      self.summary = summary
      self.workdeskName = workdeskName
      self.agentName = agentName
    }
  }
  public var title: String = "Feynest"
  public init(title: String = "Feynest") { self.title = title }
}

