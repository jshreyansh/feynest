import SwiftUI
import WidgetKit
struct RadarEntry:TimelineEntry {var date:Date;var snapshot:WatchSnapshotV1}
struct RadarProvider:TimelineProvider {
  func placeholder(in context:Context)->RadarEntry{RadarEntry(date:Date(),snapshot:.empty)}
  func getSnapshot(in context:Context,completion:@escaping(RadarEntry)->Void){completion(RadarEntry(date:Date(),snapshot:.cached()))}
  func getTimeline(in context:Context,completion:@escaping(Timeline<RadarEntry>)->Void){let now=Date(),s=WatchSnapshotV1.cached(),expiry=Date(timeIntervalSince1970:s.updatedAt/1000+90);var entries=[RadarEntry(date:now,snapshot:s)];if expiry>now {entries.append(RadarEntry(date:expiry,snapshot:s))};completion(Timeline(entries:entries,policy:.after(now.addingTimeInterval(60))))}
}
struct RadarComplicationView:View {
  @Environment(\.widgetFamily) var family
  var entry:RadarEntry
  private var s:WatchSnapshotV1 {entry.snapshot}
  private var stale:Bool {s.isStale(at:entry.date) || !s.macOnline}
  var body:some View {Group {
    if family == .accessoryRectangular {
      VStack(alignment:.leading){Label {Text(stale ? "Open iPhone":s.counts.needsYou>0 ? "Needs you · \(s.counts.needsYou)":"\(s.counts.working) working")}icon:{FeynestMarkShape().frame(width:18,height:18)}.font(.headline);Text(stale ? "Last known radar":s.needsYou.first?.prompt ?? s.agents.first(where:{$0.status=="working"})?.summary ?? "Mac online · All clear").font(.caption).lineLimit(2)}
    }else if family == .accessoryCorner {
      FeynestMarkShape().frame(width:26,height:26).widgetLabel {Text(stale ? "Refresh":"\(s.counts.working) working · \(s.counts.needsYou) needs you")}
    }else {
      Gauge(value:Double(stale ? 0:s.counts.working),in:0...Double(max(1,s.counts.working+1))){FeynestMarkShape().frame(width:16,height:16)}currentValueLabel:{if stale{Image(systemName:"iphone")}else{Text("\(s.counts.needsYou>0 ? s.counts.needsYou:s.counts.working)")}}.gaugeStyle(.accessoryCircular)
    }
  }.foregroundStyle(!stale&&s.counts.needsYou>0 ? WatchTheme.needsYou:WatchTheme.active).containerBackground(WatchTheme.background,for:.widget).privacySensitive().widgetURL(URL(string:"feynest-watch://radar"))}
}
/// Compile only in com.feynest.mobile.watchkitapp.widgets, not the Watch app target.
@main
struct FeynestWatchComplications:Widget {
  var body:some WidgetConfiguration {StaticConfiguration(kind:"FeynestRadar",provider:RadarProvider()){RadarComplicationView(entry:$0)}.configurationDisplayName("Feynest radar").description("Working agents and requests that need you.").supportedFamilies([.accessoryCircular,.accessoryCorner,.accessoryRectangular])}
}
